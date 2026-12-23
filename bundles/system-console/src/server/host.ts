import {
  KernelApiError,
  KernelProtocolError,
  type KernelClient,
  type KernelSseEvent,
} from "@ipab/kernel-client";
import type { Readable } from "node:stream";
import {
  buildAvailabilityItems,
  ConsoleToolError,
  decodeDecisionJws,
  decodeRosterJws,
  DEFAULT_CONTENT_LIST_LIMIT,
  DEFAULT_LOG_READ_LIMIT,
  DEFAULT_PREVIEW_MAX_BYTES,
  DEFAULT_TRUST_LIST_LIMIT,
  MAX_CONTENT_LIST_LIMIT,
  MAX_LOG_READ_LIMIT,
  MAX_PREVIEW_BYTES,
  MAX_TRUST_LIST_LIMIT,
  normalizeContentPath,
  type Cid,
  type ConsoleEventsState,
  type ContentBrowseRequest,
  type ContentBrowseResponse,
  type ContentPreviewBody,
  type KernelOverviewResponse,
  type SessionActionResponse,
  type SessionQueryRequest,
  type SessionQueryResponse,
  type TrustOverviewRequest,
  type TrustOverviewResponse,
} from "../shared/model.js";

const SUBSCRIBED_TOPICS = [
  "content.headChanged",
  "session.stateChanged",
  "trust.changed",
] as const;

const INITIAL_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 5_000;
const HEX_PREVIEW_BYTES = 128;

export function combineAbortSignals(
  ...signals: readonly (AbortSignal | undefined)[]
): AbortSignal | undefined {
  const active = signals.filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

function isAbortLike(cause: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (cause instanceof Error && cause.name === "AbortError") return true;
  return false;
}

export function classifyKernelError(
  cause: unknown,
  signal?: AbortSignal,
): ConsoleToolError {
  if (cause instanceof ConsoleToolError) {
    return cause;
  }
  if (isAbortLike(cause, signal)) {
    return new ConsoleToolError("CANCELLED", "Operation was cancelled.", {
      cause,
    });
  }
  if (cause instanceof KernelApiError) {
    const code = cause.code;
    if (
      code.endsWith(".notFound") ||
      code === "content.notFound" ||
      code === "session.notFound" ||
      cause.httpStatus === 404
    ) {
      return new ConsoleToolError("NOT_FOUND", cause.message, {
        details: { kernelCode: code, status: cause.httpStatus },
        cause,
      });
    }
    if (
      code.startsWith("trust.") ||
      code.includes("denied") ||
      code.includes("untrusted") ||
      cause.httpStatus === 403
    ) {
      return new ConsoleToolError("FORBIDDEN", cause.message, {
        details: { kernelCode: code, status: cause.httpStatus },
        cause,
      });
    }
    if (
      code.includes("tooLarge") ||
      code.includes("limit") ||
      cause.httpStatus === 413 ||
      cause.httpStatus === 416
    ) {
      return new ConsoleToolError("LIMIT_EXCEEDED", cause.message, {
        details: { kernelCode: code, status: cause.httpStatus },
        cause,
      });
    }
    if (cause.httpStatus === 400 || code.includes("invalid")) {
      return new ConsoleToolError("INVALID_ARGUMENT", cause.message, {
        details: { kernelCode: code, status: cause.httpStatus },
        cause,
      });
    }
    return new ConsoleToolError("KERNEL_UNAVAILABLE", cause.message, {
      details: { kernelCode: code, status: cause.httpStatus },
      cause,
    });
  }
  if (cause instanceof KernelProtocolError) {
    return new ConsoleToolError("KERNEL_UNAVAILABLE", cause.message, { cause });
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return new ConsoleToolError("KERNEL_UNAVAILABLE", message, { cause });
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface ConsoleEventTrackerOptions {
  readonly client: Pick<KernelClient, "subscribeEvents">;
  readonly signal: AbortSignal;
  readonly initialReconnectMs?: number;
  readonly maxReconnectMs?: number;
  readonly onDiagnostic?: (message: string) => void;
}

export class ConsoleEventTracker {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly initialReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly onDiagnostic: ((message: string) => void) | undefined;
  private version = 0;
  private connected = false;
  private stale = false;
  private contentVersion = 0;
  private sessionsVersion = 0;
  private trustVersion = 0;
  private lastCursor: string | null = null;
  private lastError: string | null = null;
  private readonly loopPromise: Promise<void>;

  constructor(options: ConsoleEventTrackerOptions) {
    this.initialReconnectMs =
      options.initialReconnectMs ?? INITIAL_RECONNECT_MS;
    this.maxReconnectMs = options.maxReconnectMs ?? MAX_RECONNECT_MS;
    this.onDiagnostic = options.onDiagnostic;
    this.signal = AbortSignal.any([options.signal, this.controller.signal]);
    this.loopPromise = this.runLoop(options.client);
  }

  snapshot(): ConsoleEventsState {
    return {
      version: this.version,
      connected: this.connected,
      stale: this.stale,
      contentVersion: this.contentVersion,
      sessionsVersion: this.sessionsVersion,
      trustVersion: this.trustVersion,
      lastCursor: this.lastCursor,
      lastError: this.lastError,
    };
  }

  async stop(): Promise<void> {
    if (!this.controller.signal.aborted) {
      this.controller.abort();
    }
    await this.loopPromise;
  }

  private handleEvent(event: KernelSseEvent): void {
    this.connected = true;
    this.stale = false;
    this.lastError = null;
    this.lastCursor = event.id;
    switch (event.event) {
      case "content.headChanged":
        this.contentVersion += 1;
        this.version += 1;
        break;
      case "session.stateChanged":
        this.sessionsVersion += 1;
        this.version += 1;
        break;
      case "trust.changed":
        this.trustVersion += 1;
        this.version += 1;
        break;
      default:
        break;
    }
  }

  private async runLoop(
    client: Pick<KernelClient, "subscribeEvents">,
  ): Promise<void> {
    let backoffMs = this.initialReconnectMs;
    let reconnecting = false;

    const isAborted = (): boolean => this.signal.aborted;
    while (!isAborted()) {
      try {
        const stream = client.subscribeEvents({
          topics: SUBSCRIBED_TOPICS,
          sessions: ["*"],
          ...(this.lastCursor !== null ? { lastEventId: this.lastCursor } : {}),
          signal: this.signal,
        });
        let receivedAny = false;
        for await (const event of stream) {
          if (isAborted()) break;
          if (!receivedAny) {
            receivedAny = true;
            backoffMs = this.initialReconnectMs;
            if (reconnecting) {
              reconnecting = false;
              this.contentVersion += 1;
              this.sessionsVersion += 1;
              this.trustVersion += 1;
              this.version += 1;
            }
          }
          this.handleEvent(event);
        }
        if (isAborted()) break;
        this.connected = false;
        this.stale = true;
        reconnecting = true;
        this.lastError = "Event stream closed; reconnecting.";
      } catch (cause) {
        if (isAborted()) break;
        this.connected = false;
        this.stale = true;
        reconnecting = true;
        if (
          cause instanceof KernelApiError &&
          cause.code === "events.invalidCursor"
        ) {
          this.lastCursor = null;
        }
        const message = cause instanceof Error ? cause.message : String(cause);
        this.lastError = message;
        this.onDiagnostic?.(`system-console event stream error: ${message}`);
      }
      await waitWithAbort(backoffMs, this.signal);
      backoffMs = Math.min(backoffMs * 2, this.maxReconnectMs);
    }
    this.connected = false;
  }
}

async function readStreamUpTo(
  stream: Readable,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  const onAbort = () => {
    stream.destroy(new DOMException("Stream aborted", "AbortError"));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for await (const raw of stream) {
      if (signal?.aborted) {
        stream.destroy();
        throw new DOMException("Stream aborted", "AbortError");
      }
      const chunk =
        typeof raw === "string"
          ? Buffer.from(raw, "utf8")
          : Buffer.isBuffer(raw)
            ? raw
            : Buffer.from(raw as Uint8Array);
      const remaining = maxBytes - total;
      if (chunk.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        stream.destroy();
        break;
      }
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } catch (cause) {
    if (!truncated || signal?.aborted) {
      throw cause;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: merged, truncated };
}

function buildPreviewBody(
  bytes: Uint8Array,
  totalSize: number | null,
  truncated: boolean,
): ContentPreviewBody {
  const hasNul = bytes.includes(0);
  if (!hasNul) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return {
        kind: "text",
        text,
        bytesRead: bytes.byteLength,
        totalSize,
        truncated,
      };
    } catch {
      // Fall through to binary summary when bytes are not valid UTF-8.
    }
  }
  const slice = bytes.subarray(0, HEX_PREVIEW_BYTES);
  const hexPreview = Array.from(slice, (b) =>
    b.toString(16).padStart(2, "0"),
  ).join(" ");
  return {
    kind: "binary",
    hexPreview,
    bytesRead: bytes.byteLength,
    totalSize,
    truncated,
  };
}

function parseContentRangeTotal(contentRange: string | null): number | null {
  if (!contentRange) return null;
  const match = /\/(\d+)$/.exec(contentRange.trim());
  if (!match?.[1]) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export interface SystemConsoleServiceOptions {
  readonly client: KernelClient;
  readonly signal: AbortSignal;
  readonly appCid: Cid | null;
  readonly events: ConsoleEventTracker;
}

export class SystemConsoleService {
  private readonly client: KernelClient;
  private readonly sessionSignal: AbortSignal;
  private readonly appCid: Cid | null;
  private readonly eventTracker: ConsoleEventTracker;

  constructor(options: SystemConsoleServiceOptions) {
    this.client = options.client;
    this.sessionSignal = options.signal;
    this.appCid = options.appCid;
    this.eventTracker = options.events;
  }

  events(): ConsoleEventsState {
    return this.eventTracker.snapshot();
  }

  private resolveSignal(callSignal?: AbortSignal): AbortSignal {
    return (
      combineAbortSignals(this.sessionSignal, callSignal) ?? this.sessionSignal
    );
  }

  async kernelOverview(
    callSignal?: AbortSignal,
  ): Promise<KernelOverviewResponse> {
    const signal = this.resolveSignal(callSignal);
    try {
      await this.client.kernel.ping({ signal });
      const info = await this.client.kernel.inspect({ signal });
      return {
        reachable: true,
        info,
        appCid: this.appCid,
        events: this.eventTracker.snapshot(),
      };
    } catch (cause) {
      throw classifyKernelError(cause, signal);
    }
  }

  async contentBrowse(
    request: ContentBrowseRequest,
    callSignal?: AbortSignal,
  ): Promise<ContentBrowseResponse> {
    const signal = this.resolveSignal(callSignal);
    const callOptions = { signal };
    try {
      if (request.action === "probe") {
        const availability = await this.client.content.probe(
          { cids: [...request.cids] },
          callOptions,
        );
        return buildAvailabilityItems(request.cids, availability);
      }

      const path = normalizeContentPath(request.path);
      const pinnedRoot =
        request.root ?? (await this.client.kernel.inspect(callOptions)).headCid;

      if (request.action === "list") {
        const limit = Math.min(
          request.limit ?? DEFAULT_CONTENT_LIST_LIMIT,
          MAX_CONTENT_LIST_LIMIT,
        );
        const page = await this.client.content.list(
          {
            target: { root: pinnedRoot, path },
            after: request.after ?? null,
            limit,
          },
          callOptions,
        );
        return {
          action: "list",
          root: page.rootCid,
          path,
          cid: page.cid,
          entries: page.entries,
          next: page.next,
        };
      }

      if (request.action === "inspect") {
        const inspection = await this.client.content.inspect(
          { target: { root: pinnedRoot, path } },
          callOptions,
        );
        return {
          action: "inspect",
          root: inspection.rootCid,
          path,
          cid: inspection.cid,
          node: inspection.node,
        };
      }

      const maxBytes = Math.min(
        request.maxBytes ?? DEFAULT_PREVIEW_MAX_BYTES,
        MAX_PREVIEW_BYTES,
      );
      const download = await this.client.downloadFile({
        target: { root: pinnedRoot, path },
        range: { start: 0, end: maxBytes - 1 },
        signal,
      });
      const { bytes, truncated: streamTruncated } = await readStreamUpTo(
        download.stream,
        maxBytes,
        signal,
      );
      const rangeTotal = parseContentRangeTotal(download.contentRange);
      const totalSize =
        rangeTotal ??
        (download.status === 200 && Number.isSafeInteger(download.contentLength)
          ? download.contentLength
          : null);
      const truncated =
        streamTruncated || (totalSize !== null && bytes.byteLength < totalSize);
      return {
        action: "preview",
        root: download.rootCid,
        path,
        nodeCid: download.nodeCid,
        preview: buildPreviewBody(bytes, totalSize, truncated),
      };
    } catch (cause) {
      throw classifyKernelError(cause, signal);
    }
  }

  async sessionQuery(
    request: SessionQueryRequest,
    callSignal?: AbortSignal,
  ): Promise<SessionQueryResponse> {
    const signal = this.resolveSignal(callSignal);
    const callOptions = { signal };
    try {
      if (request.action === "list") {
        const result = await this.client.session.list(callOptions);
        return {
          action: "list",
          processes: result.processes,
          cursor: result.cursor,
        };
      }
      if (request.action === "inspect") {
        const result = await this.client.session.inspect(
          { sessionId: request.sessionId },
          callOptions,
        );
        return {
          action: "inspect",
          process: result.process,
          cursor: result.cursor,
        };
      }
      const limit = Math.min(
        request.limit ?? DEFAULT_LOG_READ_LIMIT,
        MAX_LOG_READ_LIMIT,
      );
      const requestedOffset = request.offset ?? null;
      const logWindow = await this.client.session.readLogs(
        {
          sessionId: request.sessionId,
          offset: requestedOffset,
          limit,
        },
        callOptions,
      );
      const rawBytes =
        logWindow.data.length > 0
          ? Buffer.from(logWindow.data, "base64url")
          : Buffer.alloc(0);
      const text = new TextDecoder("utf-8", { fatal: false }).decode(rawBytes);
      const gapDetected =
        requestedOffset !== null &&
        BigInt(logWindow.first) > BigInt(requestedOffset);
      const hasMore = BigInt(logWindow.next) < BigInt(logWindow.end);
      return {
        action: "read_logs",
        sessionId: request.sessionId,
        first: logWindow.first,
        next: logWindow.next,
        end: logWindow.end,
        cursor: logWindow.cursor,
        text,
        byteLength: rawBytes.byteLength,
        gapDetected,
        hasMore,
      };
    } catch (cause) {
      throw classifyKernelError(cause, signal);
    }
  }

  async sessionStop(
    sessionId: string,
    confirmSessionId: string,
    callSignal?: AbortSignal,
  ): Promise<SessionActionResponse> {
    if (sessionId !== confirmSessionId) {
      throw new ConsoleToolError(
        "INVALID_ARGUMENT",
        "Confirmation sessionId does not match target sessionId.",
      );
    }
    const signal = this.resolveSignal(callSignal);
    const callOptions = { signal };
    try {
      const current = await this.client.session.inspect(
        { sessionId },
        callOptions,
      );
      if (current.process.state.kind === "exited") {
        throw new ConsoleToolError(
          "STALE_TARGET",
          `Session "${sessionId}" has already exited.`,
          { details: { sessionId, state: current.process.state } },
        );
      }
      const snapshot = await this.client.session.stop(
        { sessionId },
        callOptions,
      );
      return { action: "stop", snapshot };
    } catch (cause) {
      throw classifyKernelError(cause, signal);
    }
  }

  async sessionKill(
    sessionId: string,
    confirmSessionId: string,
    confirmKill: boolean,
    callSignal?: AbortSignal,
  ): Promise<SessionActionResponse> {
    if (sessionId !== confirmSessionId || !confirmKill) {
      throw new ConsoleToolError(
        "INVALID_ARGUMENT",
        "Kill confirmation requires matching confirmSessionId and confirmKill=true.",
      );
    }
    const signal = this.resolveSignal(callSignal);
    const callOptions = { signal };
    try {
      const current = await this.client.session.inspect(
        { sessionId },
        callOptions,
      );
      if (current.process.state.kind === "exited") {
        throw new ConsoleToolError(
          "STALE_TARGET",
          `Session "${sessionId}" has already exited.`,
          { details: { sessionId, state: current.process.state } },
        );
      }
      const snapshot = await this.client.session.kill(
        { sessionId },
        callOptions,
      );
      return { action: "kill", snapshot };
    } catch (cause) {
      throw classifyKernelError(cause, signal);
    }
  }

  async trustOverview(
    request: TrustOverviewRequest,
    callSignal?: AbortSignal,
  ): Promise<TrustOverviewResponse> {
    const signal = this.resolveSignal(callSignal);
    const callOptions = { signal };
    try {
      if (request.action === "inspect") {
        const [info, authority] = await Promise.all([
          this.client.kernel.inspect(callOptions),
          this.client.trust.inspect(callOptions),
        ]);
        return {
          action: "inspect",
          localDeviceId: info.deviceId,
          authority: {
            root: authority.root,
            generation: authority.generation,
            epoch: authority.epoch,
            hasRoster: authority.roster !== null,
          },
          roster: decodeRosterJws(authority.roster, info.deviceId),
        };
      }
      if (request.action === "list_decisions") {
        const limit = Math.min(
          request.limit ?? DEFAULT_TRUST_LIST_LIMIT,
          MAX_TRUST_LIST_LIMIT,
        );
        const evidence = await this.client.trust.list(
          {
            appCid: request.appCid,
            deviceId: request.deviceId ?? null,
            after: request.after ?? null,
            limit,
          },
          callOptions,
        );
        return {
          action: "list_decisions",
          appCid: request.appCid,
          deviceId: request.deviceId ?? null,
          epoch: evidence.epoch,
          revision: evidence.revision,
          next: evidence.next,
          decisions: evidence.records.map((record) =>
            decodeDecisionJws(record),
          ),
        };
      }
      const verdict = await this.client.trust.evaluate(
        {
          appCid: request.appCid,
          deviceId: request.deviceId,
        },
        callOptions,
      );
      return {
        action: "evaluate",
        appCid: request.appCid,
        deviceId: request.deviceId,
        verdict,
      };
    } catch (cause) {
      throw classifyKernelError(cause, signal);
    }
  }
}
