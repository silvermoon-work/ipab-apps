import {
  HostApiError,
  L1IpcClient,
  type ActivityView,
  type HandoffNoteCurrent,
  type L1HostStatusResponse,
  type OpenBytes,
  type RunRecord,
  type ServiceView,
} from "@ipab/host-client";
import {
  KernelApiError,
  type Entry,
  type KernelClient,
} from "@ipab/kernel-client";
import {
  ConsoleToolError,
  DEFAULT_ACTIVITY_WAIT_TIMEOUT_MS,
  DEFAULT_APPS_BINDINGS_LIMIT,
  DEFAULT_L1_LIST_LIMIT,
  DEFAULT_LOG_READ_LIMIT,
  DEFAULT_NOTE_HISTORY_LIMIT,
  MAX_ACTIVITY_WAIT_BYTES,
  MAX_ACTIVITY_WAIT_TIMEOUT_MS,
  MAX_APPS_BINDINGS_LIMIT,
  MAX_L1_LIST_LIMIT,
  MAX_LOG_READ_LIMIT,
  MAX_NOTE_HISTORY_LIMIT,
  type FallbackBindingDto,
  type L1ActivitiesRequest,
  type L1ActivitiesResponse,
  type L1ActivityDetailDto,
  type L1ActivityEventSummaryDto,
  type L1ActivitySummaryDto,
  type L1AppsBindingsRequest,
  type L1AppsBindingsResponse,
  type L1EventsState,
  type L1GatewayMemberStatusDto,
  type L1GatewayStatusDto,
  type L1HostStatusResponseDto,
  type L1NoteCurrentDto,
  type L1NoteHistoryEntryDto,
  type L1RunSummaryDto,
  type L1ServiceDetailDto,
  type L1ServicesRequest,
  type L1ServicesResponse,
  type L1ServiceSummaryDto,
  type RegisteredAppDto,
  type SchemaBindingDto,
} from "../shared/model.js";
import {
  maskOptionalText,
  maskSensitiveText,
  truncateMaskedText,
} from "../shared/redact.js";
import { classifyKernelError, combineAbortSignals } from "./host.js";

const WINDOWS_L0_PIPE_RE =
  /^\\\\\.\\pipe\\ipab-([0-9a-f]{64})-([0-9a-f]{32})$/i;
const UNIX_L0_SOCKET_RE = /^(.*[/\\])([0-9a-f]{32})\.sock$/i;
const REMOTE_URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

const MAX_ERROR_CHARS = 512;
const MAX_NOTE_CURRENT_CHARS = 4_096;
const MAX_NOTE_HISTORY_CHARS = 1_024;
const MAX_ARGV_ITEMS = 32;
const MAX_ARGV_ITEM_CHARS = 256;
const MAX_NAMESPACE_SCAN_ENTRIES = 500;
const NAMESPACE_PAGE_LIMIT = 50;

/**
 * Deterministically derive the local L1 Host IPC endpoint from the L0 Kernel endpoint.
 * Never matches remote URLs and never falls back from remote to local.
 */
export function deriveL1EndpointFromKernelEndpoint(
  kernelEndpoint: string | null | undefined,
): string | null {
  if (!kernelEndpoint) return null;
  const trimmed = kernelEndpoint.trim();
  if (trimmed.length === 0 || REMOTE_URL_RE.test(trimmed)) {
    return null;
  }

  const winMatch = WINDOWS_L0_PIPE_RE.exec(trimmed);
  if (winMatch?.[1] && winMatch[2]) {
    return `\\\\.\\pipe\\ipab-host-${winMatch[1].toLowerCase()}-${winMatch[2].toLowerCase()}`;
  }

  const unixMatch = UNIX_L0_SOCKET_RE.exec(trimmed);
  if (unixMatch?.[1] && unixMatch[2]) {
    return `${unixMatch[1]}${unixMatch[2].toLowerCase()}-host.sock`;
  }

  return null;
}

/**
 * Public L1 Host `POST /v1/activities/wait` contract (read-only long-poll over
 * per-activity event sequences). Declared locally so System Console stays
 * compatible with `@ipab/host-client@0.3.0-rc.0` while using the public RPC.
 */
export interface L1ActivityEventRecord {
  readonly activityId?: string;
  readonly seq: number;
  readonly kind: string;
  readonly at: string;
  readonly payload?: unknown;
  readonly reason: string | null;
  readonly submissionId: string | null;
}

export interface L1ActivityWaitInput {
  readonly activityId: string;
  readonly afterSeq?: number;
  readonly snapshotTail?: number;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

export interface L1ActivityWaitResult {
  readonly activityId: string;
  readonly events: readonly L1ActivityEventRecord[];
  readonly nextSeq: number;
  readonly snapshotTail: number;
  readonly hasMore: boolean;
  readonly timedOut: boolean;
  readonly terminated: boolean;
  readonly reason: string | null;
}

/**
 * Strictly read-only subset of `L1IpcClient` permitted inside System Console.
 * Write, attach, heartbeat, detach, suspend, kill, and mutation RPCs are excluded by type.
 */
export type ReadOnlyL1Client = Pick<
  L1IpcClient,
  | "hostStatus"
  | "serviceList"
  | "serviceInspect"
  | "activityList"
  | "activityInspect"
  | "activityLogs"
  | "noteGet"
  | "noteHistory"
  | "openEvents"
> & {
  readonly activityWait: (
    input: L1ActivityWaitInput,
    opts?: { readonly signal?: AbortSignal },
  ) => Promise<L1ActivityWaitResult>;
};

export function createReadOnlyL1Client(endpoint: string): ReadOnlyL1Client {
  const client = new L1IpcClient({ endpoint });
  const maybeWithWait = client as L1IpcClient & {
    activityWait?: (
      input: L1ActivityWaitInput,
      opts?: { readonly signal?: AbortSignal },
    ) => Promise<L1ActivityWaitResult>;
  };
  return {
    hostStatus: (opts) => client.hostStatus(opts),
    serviceList: (opts) => client.serviceList(opts),
    serviceInspect: (serviceId, opts) => client.serviceInspect(serviceId, opts),
    activityList: (opts) => client.activityList(opts),
    activityInspect: (activityId, opts) =>
      client.activityInspect(activityId, opts),
    activityLogs: (input, opts) => client.activityLogs(input, opts),
    activityWait: (input, opts) =>
      typeof maybeWithWait.activityWait === "function"
        ? maybeWithWait.activityWait(input, opts)
        : client.requestJson<L1ActivityWaitResult>(
            "POST",
            "/v1/activities/wait",
            input,
            opts,
          ),
    noteGet: (activityId, opts) => client.noteGet(activityId, opts),
    noteHistory: (activityId, opts) => client.noteHistory(activityId, opts),
    openEvents: (options) => client.openEvents(options),
  };
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface ParsedSseFrame {
  readonly id: string | null;
  readonly event: string | null;
  readonly data: string;
}

/**
 * Parse an OpenBytes SSE stream into discrete frames.
 */
export async function* parseSseFrames(
  source: OpenBytes,
  signal: AbortSignal,
): AsyncIterable<ParsedSseFrame> {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let buffer = "";
  let frameId: string | null = null;
  let frameEvent: string | null = null;
  let dataLines: string[] = [];

  const flush = (): ParsedSseFrame | null => {
    if (frameId === null && frameEvent === null && dataLines.length === 0) {
      return null;
    }
    const frame: ParsedSseFrame = {
      id: frameId,
      event: frameEvent,
      data: dataLines.join("\n"),
    };
    frameId = null;
    frameEvent = null;
    dataLines = [];
    return frame;
  };

  const onAbort = () => {
    source.cancel();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    for await (const chunk of source.bytes) {
      if (signal.aborted) break;
      buffer += decoder.decode(chunk, { stream: true });
      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        let line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        if (line.endsWith("\r")) {
          line = line.slice(0, -1);
        }
        if (line.length === 0) {
          const frame = flush();
          if (frame) yield frame;
        } else if (!line.startsWith(":")) {
          const colonIdx = line.indexOf(":");
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
          if (value.startsWith(" ")) {
            value = value.slice(1);
          }
          if (field === "id") {
            frameId = value;
          } else if (field === "event") {
            frameEvent = value;
          } else if (field === "data") {
            dataLines.push(value);
          }
        }
        newlineIdx = buffer.indexOf("\n");
      }
    }
    const tail = flush();
    if (tail && !signal.aborted) {
      yield tail;
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    source.cancel();
  }
}

export interface L1EventTrackerOptions {
  readonly signal: AbortSignal;
  readonly available: boolean;
  readonly initialReconnectMs?: number;
  readonly maxReconnectMs?: number;
  readonly onDiagnostic?: (message: string) => void;
  readonly now?: () => Date;
}

export class L1EventTracker {
  private readonly signal: AbortSignal;
  private readonly available: boolean;
  private readonly initialReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly onDiagnostic?: (message: string) => void;
  private readonly now: () => Date;

  private version = 0;
  private connected = false;
  private stale = false;
  private servicesVersion = 0;
  private activitiesVersion = 0;
  private gatewayVersion = 0;
  private lastCursor: string | null = null;
  private lastEventAt: string | null = null;
  private lastError: string | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(options: L1EventTrackerOptions) {
    this.signal = options.signal;
    this.available = options.available;
    this.initialReconnectMs = options.initialReconnectMs ?? 1_000;
    this.maxReconnectMs = options.maxReconnectMs ?? 15_000;
    if (options.onDiagnostic) {
      this.onDiagnostic = options.onDiagnostic;
    }
    this.now = options.now ?? (() => new Date());
    if (!this.available) {
      this.lastError = "No local L1 Host endpoint derived.";
    }
  }

  snapshot(): L1EventsState {
    if (!this.available) {
      return {
        available: false,
        mode: "unavailable",
        version: this.version,
        connected: false,
        stale: false,
        servicesVersion: this.servicesVersion,
        activitiesVersion: this.activitiesVersion,
        gatewayVersion: this.gatewayVersion,
        lastCursor: this.lastCursor,
        lastEventAt: this.lastEventAt,
        lastError: this.lastError,
      };
    }
    const mode = this.connected && !this.stale ? "sse" : "polling";
    return {
      available: true,
      mode,
      version: this.version,
      connected: this.connected,
      stale: this.stale,
      servicesVersion: this.servicesVersion,
      activitiesVersion: this.activitiesVersion,
      gatewayVersion: this.gatewayVersion,
      lastCursor: this.lastCursor,
      lastEventAt: this.lastEventAt,
      lastError: this.lastError,
    };
  }

  start(client: Pick<ReadOnlyL1Client, "openEvents">): void {
    if (!this.available || this.loopPromise) return;
    this.loopPromise = this.runLoop(client).catch((cause: unknown) => {
      if (this.signal.aborted) return;
      const message = maskSensitiveText(
        cause instanceof Error ? cause.message : String(cause),
      );
      this.lastError = message;
      this.connected = false;
      this.stale = true;
      this.onDiagnostic?.(
        `system-console L1 event loop terminated: ${message}`,
      );
    });
  }

  async waitForExit(): Promise<void> {
    if (this.loopPromise) {
      await this.loopPromise;
    }
  }

  private bumpAllVersions(): void {
    this.servicesVersion += 1;
    this.activitiesVersion += 1;
    this.gatewayVersion += 1;
    this.version += 1;
  }

  private handleFrame(frame: ParsedSseFrame): void {
    this.connected = true;
    this.stale = false;
    this.lastError = null;
    this.lastEventAt = this.now().toISOString();
    if (frame.id && frame.id.length > 0) {
      this.lastCursor = frame.id;
    }

    const topic = this.extractTopic(frame);
    if (!topic) {
      this.bumpAllVersions();
      return;
    }

    if (topic === "events.gap" || topic.includes("gap")) {
      this.stale = true;
      this.bumpAllVersions();
      return;
    }

    let bumped = false;
    if (topic.startsWith("service.") || topic.startsWith("session.")) {
      this.servicesVersion += 1;
      bumped = true;
    }
    if (
      topic.startsWith("activity.") ||
      topic.startsWith("note.") ||
      topic.startsWith("session.")
    ) {
      this.activitiesVersion += 1;
      bumped = true;
    }
    if (
      topic.startsWith("host.") ||
      topic.startsWith("gateway.") ||
      topic.startsWith("trust.") ||
      topic.startsWith("watchdog.")
    ) {
      this.gatewayVersion += 1;
      bumped = true;
    }
    if (!bumped) {
      this.bumpAllVersions();
    } else {
      this.version += 1;
    }
  }

  private extractTopic(frame: ParsedSseFrame): string | null {
    if (frame.event && frame.event !== "message") {
      return frame.event;
    }
    if (frame.data.length === 0) return null;
    try {
      const parsed = JSON.parse(frame.data) as Record<string, unknown>;
      const rawTopic =
        typeof parsed["topic"] === "string"
          ? parsed["topic"]
          : typeof parsed["type"] === "string"
            ? parsed["type"]
            : null;
      return rawTopic;
    } catch {
      return null;
    }
  }

  private async runLoop(
    client: Pick<ReadOnlyL1Client, "openEvents">,
  ): Promise<void> {
    let backoffMs = this.initialReconnectMs;
    let reconnecting = false;
    const isAborted = (): boolean => this.signal.aborted;

    while (!isAborted()) {
      try {
        const stream = await client.openEvents({
          topics: ["*"],
          sessions: ["*"],
          ...(this.lastCursor !== null ? { lastEventId: this.lastCursor } : {}),
          signal: this.signal,
        });
        this.connected = true;
        this.stale = false;
        this.lastError = null;
        if (reconnecting) {
          reconnecting = false;
          this.bumpAllVersions();
        }
        backoffMs = this.initialReconnectMs;
        for await (const frame of parseSseFrames(stream, this.signal)) {
          if (isAborted()) break;
          this.handleFrame(frame);
        }
        if (isAborted()) break;
        this.connected = false;
        this.stale = true;
        reconnecting = true;
        this.lastError = "L1 event stream closed; polling fallback active.";
      } catch (cause) {
        if (isAborted()) break;
        this.connected = false;
        this.stale = true;
        reconnecting = true;
        if (
          cause instanceof HostApiError &&
          (cause.code === "events.invalidCursor" ||
            cause.code === "INVALID_CURSOR")
        ) {
          this.lastCursor = null;
        }
        const message = maskSensitiveText(
          cause instanceof Error ? cause.message : String(cause),
        );
        this.lastError = message;
        this.onDiagnostic?.(`system-console L1 event stream error: ${message}`);
      }
      await waitWithAbort(backoffMs, this.signal);
      backoffMs = Math.min(backoffMs * 2, this.maxReconnectMs);
    }
    this.connected = false;
  }
}

function projectRunSummary(run: RunRecord | null): L1RunSummaryDto | null {
  if (!run) return null;
  return {
    runId: run.runId,
    status: run.status,
    sessionId: run.sessionId,
    exitKind: run.exitKind,
    exitCode: run.exitCode,
    exitSignal: run.exitSignal,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  };
}

function projectServiceSummary(view: ServiceView): L1ServiceSummaryDto {
  const err = truncateMaskedText(view.runtime.lastError, MAX_ERROR_CHARS);
  return {
    serviceId: view.service.serviceId,
    appCid: view.service.appCid,
    enabled: view.service.enabled,
    desired: view.service.desired,
    authorized: view.activeGrant !== null && view.activeGrant.active,
    runtimeStatus: view.runtime.status,
    consecutiveFailures: view.runtime.consecutiveFailures,
    totalRestarts: view.runtime.totalRestarts,
    nextRetryAt: view.runtime.nextRetryAt,
    lastError: err.text,
    lastErrorTruncated: err.truncated,
    activeRun: projectRunSummary(view.activeRun),
    updatedAt: view.runtime.updatedAt || view.service.updatedAt,
  };
}

function projectGatewayStatus(
  raw: L1HostStatusResponse["gateway"] & {
    readonly lastSuccessAt?: unknown;
    readonly members?: unknown;
  },
): L1GatewayStatusDto {
  const lastSuccessAt =
    typeof raw.lastSuccessAt === "string" && raw.lastSuccessAt.trim().length > 0
      ? raw.lastSuccessAt
      : null;
  const membersAvailable = Array.isArray(raw.members);
  const members: L1GatewayMemberStatusDto[] = [];
  if (Array.isArray(raw.members)) {
    for (const entry of raw.members) {
      if (!entry || typeof entry !== "object") continue;
      const candidate = entry as Record<string, unknown>;
      if (
        typeof candidate.deviceId !== "string" ||
        candidate.deviceId.length === 0
      ) {
        continue;
      }
      members.push({
        deviceId: maskSensitiveText(candidate.deviceId),
        authorized: candidate.authorized === true,
        connected: candidate.connected === true,
        activeConnections:
          typeof candidate.activeConnections === "number" &&
          Number.isFinite(candidate.activeConnections) &&
          candidate.activeConnections >= 0
            ? Math.trunc(candidate.activeConnections)
            : 0,
        activeStreams:
          typeof candidate.activeStreams === "number" &&
          Number.isFinite(candidate.activeStreams) &&
          candidate.activeStreams >= 0
            ? Math.trunc(candidate.activeStreams)
            : 0,
        lastSuccessAt:
          typeof candidate.lastSuccessAt === "string" &&
          candidate.lastSuccessAt.trim().length > 0
            ? candidate.lastSuccessAt
            : null,
      });
    }
    members.sort((a, b) => a.deviceId.localeCompare(b.deviceId));
  }
  return {
    enabled: raw.enabled,
    state: raw.state,
    listening: raw.listening,
    reason: maskOptionalText(raw.reason),
    endpoint: maskOptionalText(raw.endpoint ?? null),
    lastSuccessAt,
    members,
    membersAvailable,
  };
}

function projectServiceDetail(view: ServiceView): L1ServiceDetailDto {
  const summary = projectServiceSummary(view);
  const argvTemplate = view.service.argvTemplate
    .slice(0, MAX_ARGV_ITEMS)
    .map((item) => truncateMaskedText(item, MAX_ARGV_ITEM_CHARS).text ?? "");
  return {
    ...summary,
    configRevision: view.service.configRevision,
    restartPolicy: view.service.restartPolicy,
    contractVersion: view.service.contractVersion,
    argvTemplate,
    runGeneration: view.runtime.runGeneration,
    failureWindowStartedAt: view.runtime.failureWindowStartedAt,
    activeGrant: view.activeGrant
      ? {
          grantId: view.activeGrant.grantId,
          active: view.activeGrant.active,
          approvedEpoch: view.activeGrant.approvedEpoch,
          revokedReason: maskOptionalText(view.activeGrant.revokedReason),
          createdAt: view.activeGrant.createdAt,
        }
      : null,
  };
}

function projectActivitySummary(view: ActivityView): L1ActivitySummaryDto {
  return {
    activityId: view.activity.activityId,
    appCid: view.activity.appCid,
    targetId: view.activity.targetId,
    lifecycle: view.activity.lifecycle,
    processState: view.activity.processState,
    linkState: view.activity.linkState,
    operationState: view.activity.operationState,
    attachmentCount: view.attachments.length,
    activeRunStatus: view.activeRun?.status ?? null,
    sessionId: view.activeRun?.sessionId ?? null,
    detachedSince:
      view.activity.linkState === "detached"
        ? view.activity.lastInteractionAt
        : null,
    lastInteractionAt: view.activity.lastInteractionAt,
    updatedAt: view.activity.updatedAt,
  };
}

function projectNoteCurrent(note: HandoffNoteCurrent): L1NoteCurrentDto {
  const masked = truncateMaskedText(note.text, MAX_NOTE_CURRENT_CHARS);
  return {
    activityId: note.activityId,
    version: note.version,
    text: masked.text,
    textTruncated: masked.truncated,
    author: maskOptionalText(note.author),
    operationId: note.operationId,
    updatedAt: note.updatedAt,
  };
}

function formatL1UnavailableReason(cause: unknown): string {
  if (cause instanceof HostApiError) {
    return maskSensitiveText(`${cause.code}: ${cause.message}`);
  }
  if (cause instanceof Error) {
    const code = (cause as NodeJS.ErrnoException).code;
    const prefix = code ? `${code}: ` : "";
    return maskSensitiveText(`${prefix}${cause.message}`);
  }
  return maskSensitiveText(String(cause));
}

function decodeBase64UrlBytes(encoded: string): Uint8Array {
  if (encoded.length === 0) return new Uint8Array(0);
  const normalized = encoded
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(encoded.length / 4) * 4, "=");
  return new Uint8Array(Buffer.from(normalized, "base64"));
}

async function listDirectoryAll(
  kernelClient: KernelClient,
  root: string,
  dirPath: string,
  signal: AbortSignal,
): Promise<{
  readonly entries: readonly Entry[];
  readonly truncated: boolean;
}> {
  const entries: Entry[] = [];
  let after: string | null = null;
  let truncated = false;
  while (entries.length < MAX_NAMESPACE_SCAN_ENTRIES) {
    try {
      const page = await kernelClient.content.list(
        {
          target: { root, path: dirPath },
          after,
          limit: NAMESPACE_PAGE_LIMIT,
        },
        { signal },
      );
      for (const entry of page.entries) {
        entries.push(entry);
        if (entries.length >= MAX_NAMESPACE_SCAN_ENTRIES) {
          if (page.next !== null) {
            truncated = true;
          }
          break;
        }
      }
      if (!page.next || entries.length >= MAX_NAMESPACE_SCAN_ENTRIES) {
        if (page.next) truncated = true;
        break;
      }
      after = page.next;
    } catch (cause) {
      if (
        cause instanceof KernelApiError &&
        cause.code === "content.notFound"
      ) {
        return { entries: [], truncated: false };
      }
      throw cause;
    }
  }
  return { entries, truncated };
}

export interface SystemConsoleL1ServiceOptions {
  readonly kernelClient: KernelClient;
  readonly l1Client: ReadOnlyL1Client | null;
  readonly l1Events: L1EventTracker;
  readonly signal: AbortSignal;
  readonly now?: () => Date;
}

export class SystemConsoleL1Service {
  private readonly kernelClient: KernelClient;
  private readonly l1Client: ReadOnlyL1Client | null;
  private readonly l1Events: L1EventTracker;
  private readonly sessionSignal: AbortSignal;
  private readonly now: () => Date;

  constructor(options: SystemConsoleL1ServiceOptions) {
    this.kernelClient = options.kernelClient;
    this.l1Client = options.l1Client;
    this.l1Events = options.l1Events;
    this.sessionSignal = options.signal;
    this.now = options.now ?? (() => new Date());
  }

  eventsSnapshot(): L1EventsState {
    return this.l1Events.snapshot();
  }

  private resolveSignal(callSignal?: AbortSignal): AbortSignal {
    return (
      combineAbortSignals(this.sessionSignal, callSignal) ?? this.sessionSignal
    );
  }

  private checkAborted(signal: AbortSignal): void {
    if (signal.aborted) {
      throw new ConsoleToolError("CANCELLED", "Operation was cancelled.");
    }
  }

  async hostStatus(callSignal?: AbortSignal): Promise<L1HostStatusResponseDto> {
    const signal = this.resolveSignal(callSignal);
    const checkedAt = this.now().toISOString();
    if (!this.l1Client) {
      return {
        available: false,
        reason: "Local L1 Host is not available (running in L0-only mode).",
        events: this.l1Events.snapshot(),
        checkedAt,
      };
    }
    try {
      const status: L1HostStatusResponse = await this.l1Client.hostStatus({
        signal,
      });
      return {
        available: true,
        deviceId: status.deviceId,
        workbenchRunId: status.workbenchRunId,
        stateHash: status.stateHash,
        trustUnavailable: status.trustUnavailable,
        shutdownFence: status.shutdownFence,
        watchdog: {
          state: status.watchdog.state,
          pid: status.watchdog.pid,
          restartCount: status.watchdog.restartCount,
          shutdownFence: status.watchdog.shutdownFence,
          kernelReachable: status.kernel !== null,
          kernelVersion: status.kernel?.implementation.version ?? null,
          kernelBoot: status.kernel?.abiVersion ?? null,
        },
        gateway: projectGatewayStatus(status.gateway),
        events: this.l1Events.snapshot(),
        checkedAt,
      };
    } catch (cause) {
      this.checkAborted(signal);
      return {
        available: false,
        reason: formatL1UnavailableReason(cause),
        events: this.l1Events.snapshot(),
        checkedAt,
      };
    }
  }

  async services(
    request: L1ServicesRequest,
    callSignal?: AbortSignal,
  ): Promise<L1ServicesResponse> {
    const signal = this.resolveSignal(callSignal);
    const checkedAt = this.now().toISOString();
    if (!this.l1Client) {
      if (request.action === "inspect") {
        return {
          action: "inspect",
          available: false,
          serviceId: request.serviceId,
          reason: "Local L1 Host is not available (running in L0-only mode).",
          checkedAt,
        };
      }
      return {
        action: "list",
        available: false,
        reason: "Local L1 Host is not available (running in L0-only mode).",
        checkedAt,
      };
    }

    try {
      if (request.action === "list") {
        const offset = request.offset ?? 0;
        const limit = Math.min(
          request.limit ?? DEFAULT_L1_LIST_LIMIT,
          MAX_L1_LIST_LIMIT,
        );
        const result = await this.l1Client.serviceList({ signal });
        const sorted = [...result.services].sort((a, b) =>
          a.service.serviceId.localeCompare(b.service.serviceId),
        );
        const page = sorted.slice(offset, offset + limit);
        return {
          action: "list",
          available: true,
          services: page.map(projectServiceSummary),
          total: sorted.length,
          offset,
          limit,
          hasMore: offset + page.length < sorted.length,
          checkedAt,
        };
      }

      const view = await this.l1Client.serviceInspect(request.serviceId, {
        signal,
      });
      return {
        action: "inspect",
        available: true,
        service: projectServiceDetail(view),
        checkedAt,
      };
    } catch (cause) {
      this.checkAborted(signal);
      if (cause instanceof HostApiError && cause.statusCode === 404) {
        throw new ConsoleToolError("NOT_FOUND", cause.message, { cause });
      }
      if (request.action === "inspect") {
        return {
          action: "inspect",
          available: false,
          serviceId: request.serviceId,
          reason: formatL1UnavailableReason(cause),
          checkedAt,
        };
      }
      return {
        action: "list",
        available: false,
        reason: formatL1UnavailableReason(cause),
        checkedAt,
      };
    }
  }

  async activities(
    request: L1ActivitiesRequest,
    callSignal?: AbortSignal,
  ): Promise<L1ActivitiesResponse> {
    const signal = this.resolveSignal(callSignal);
    const checkedAt = this.now().toISOString();
    if (!this.l1Client) {
      const reason =
        "Local L1 Host is not available (running in L0-only mode).";
      if (request.action === "list") {
        return { action: "list", available: false, reason, checkedAt };
      }
      return {
        action: request.action,
        available: false,
        activityId: request.activityId,
        reason,
        checkedAt,
      };
    }

    try {
      if (request.action === "list") {
        const offset = request.offset ?? 0;
        const limit = Math.min(
          request.limit ?? DEFAULT_L1_LIST_LIMIT,
          MAX_L1_LIST_LIMIT,
        );
        const result = await this.l1Client.activityList({ signal });
        const sorted = [...result.activities].sort((a, b) =>
          b.activity.updatedAt.localeCompare(a.activity.updatedAt),
        );
        const page = sorted.slice(offset, offset + limit);
        return {
          action: "list",
          available: true,
          activities: page.map(projectActivitySummary),
          total: sorted.length,
          offset,
          limit,
          hasMore: offset + page.length < sorted.length,
          checkedAt,
        };
      }

      if (request.action === "inspect") {
        const view = await this.l1Client.activityInspect(request.activityId, {
          signal,
        });
        let note: L1NoteCurrentDto = {
          activityId: request.activityId,
          version: 0,
          text: null,
          textTruncated: false,
          author: null,
          operationId: null,
          updatedAt: null,
        };
        let noteAvailable = true;
        let noteError: string | null = null;
        try {
          const currentNote = await this.l1Client.noteGet(request.activityId, {
            signal,
          });
          note = projectNoteCurrent(currentNote);
        } catch (noteCause) {
          this.checkAborted(signal);
          noteAvailable = false;
          noteError = formatL1UnavailableReason(noteCause);
        }
        const detail: L1ActivityDetailDto = {
          ...projectActivitySummary(view),
          createdAt: view.activity.createdAt,
          activeRun: projectRunSummary(view.activeRun),
          attachments: view.attachments.map((att) => ({
            attachmentId: att.attachmentId,
            participantId: att.participantId,
            expiresAt: att.expiresAt,
            createdAt: att.createdAt,
            updatedAt: att.updatedAt,
          })),
          note,
          noteAvailable,
          noteError,
        };
        return {
          action: "inspect",
          available: true,
          activity: detail,
          checkedAt,
        };
      }

      if (request.action === "read_logs") {
        const limit = Math.min(
          request.limit ?? DEFAULT_LOG_READ_LIMIT,
          MAX_LOG_READ_LIMIT,
        );
        const requestedOffset = request.offset ?? null;
        const logWindow = await this.l1Client.activityLogs(
          {
            activityId: request.activityId,
            offset: requestedOffset,
            limit,
          },
          { signal },
        );
        const rawBytes = decodeBase64UrlBytes(logWindow.data);
        const rawText = new TextDecoder("utf-8", { fatal: false }).decode(
          rawBytes,
        );
        const text = maskSensitiveText(rawText);
        const gapDetected =
          requestedOffset !== null &&
          BigInt(requestedOffset) < BigInt(logWindow.first);
        const hasMore = BigInt(logWindow.next) < BigInt(logWindow.end);
        return {
          action: "read_logs",
          available: true,
          activityId: request.activityId,
          first: logWindow.first,
          next: logWindow.next,
          end: logWindow.end,
          text,
          byteLength: rawBytes.byteLength,
          gapDetected,
          hasMore,
          checkedAt,
        };
      }

      if (request.action === "note_history") {
        const offset = request.offset ?? 0;
        const limit = Math.min(
          request.limit ?? DEFAULT_NOTE_HISTORY_LIMIT,
          MAX_NOTE_HISTORY_LIMIT,
        );
        const history = await this.l1Client.noteHistory(request.activityId, {
          signal,
        });
        const sorted = [...history.entries].sort(
          (a, b) => b.version - a.version,
        );
        const page = sorted.slice(offset, offset + limit);
        const entries: L1NoteHistoryEntryDto[] = page.map((entry) => {
          const masked = truncateMaskedText(entry.text, MAX_NOTE_HISTORY_CHARS);
          return {
            version: entry.version,
            text: masked.text,
            textTruncated: masked.truncated,
            author: maskSensitiveText(entry.author),
            operationId: entry.operationId,
            createdAt: entry.createdAt,
          };
        });
        return {
          action: "note_history",
          available: true,
          activityId: request.activityId,
          entries,
          total: sorted.length,
          offset,
          limit,
          hasMore: offset + entries.length < sorted.length,
          checkedAt,
        };
      }

      // action === "wait"
      // Read-only bounded wait via public Host `activityWait` (`POST /v1/activities/wait`).
      // Never converts Kernel SSE IDs to activity sequences and never calls attach/heartbeat.
      const timeoutMs = Math.min(
        request.timeoutMs ?? DEFAULT_ACTIVITY_WAIT_TIMEOUT_MS,
        MAX_ACTIVITY_WAIT_TIMEOUT_MS,
      );
      const maxBytes = Math.min(
        request.maxBytes ?? MAX_ACTIVITY_WAIT_BYTES,
        MAX_ACTIVITY_WAIT_BYTES,
      );

      const waitAc = new AbortController();
      const onOuterAbort = (): void => {
        waitAc.abort(signal.reason);
      };
      signal.addEventListener("abort", onOuterAbort, { once: true });
      const waitTimer = setTimeout(() => {
        waitAc.abort();
      }, timeoutMs);

      let waitResult: L1ActivityWaitResult;
      try {
        waitResult = await this.l1Client.activityWait(
          {
            activityId: request.activityId,
            ...(request.afterSeq !== undefined
              ? { afterSeq: request.afterSeq }
              : {}),
            ...(request.snapshotTail !== undefined
              ? { snapshotTail: request.snapshotTail }
              : {}),
            timeoutMs,
            maxBytes,
          },
          { signal: waitAc.signal },
        );
      } catch (err) {
        this.checkAborted(signal);
        if (waitAc.signal.aborted) {
          return {
            action: "wait",
            available: true,
            activityId: request.activityId,
            events: [],
            nextSeq: request.afterSeq ?? 0,
            snapshotTail: request.snapshotTail ?? request.afterSeq ?? 0,
            hasMore: false,
            timedOut: true,
            terminated: false,
            gapDetected: false,
            reason: null,
            checkedAt,
          };
        }
        if (err instanceof HostApiError && err.code === "INVALID_CURSOR") {
          return {
            action: "wait",
            available: true,
            activityId: request.activityId,
            events: [],
            nextSeq: 0,
            snapshotTail: 0,
            hasMore: false,
            timedOut: false,
            terminated: false,
            gapDetected: true,
            reason: maskOptionalText(err.message) ?? "INVALID_CURSOR",
            checkedAt,
          };
        }
        throw err;
      } finally {
        clearTimeout(waitTimer);
        signal.removeEventListener("abort", onOuterAbort);
      }

      const MAX_WAIT_EVENTS = 20;
      const events: L1ActivityEventSummaryDto[] = [];
      let bytesUsed = 0;
      let locallyTruncated = false;
      for (const event of waitResult.events) {
        if (events.length >= MAX_WAIT_EVENTS) {
          locallyTruncated = true;
          break;
        }
        const normalizedKind = maskSensitiveText(event.kind).trim() || "event";
        const rawReason =
          typeof event.reason === "string" && event.reason.trim().length > 0
            ? maskOptionalText(event.reason)
            : null;
        const projected: L1ActivityEventSummaryDto = {
          seq: event.seq,
          kind: normalizedKind,
          at: event.at,
          reason: rawReason,
          submissionId: maskOptionalText(event.submissionId),
        };
        const eventBytes = Buffer.byteLength(JSON.stringify(projected), "utf8");
        if (events.length > 0 && bytesUsed + eventBytes > maxBytes) {
          locallyTruncated = true;
          break;
        }
        events.push(projected);
        bytesUsed += eventBytes;
      }

      const firstEvent = events[0];
      const lastEvent = events[events.length - 1];
      const gapDetected =
        request.afterSeq !== undefined &&
        firstEvent !== undefined &&
        firstEvent.seq > request.afterSeq + 1;
      const nextSeq =
        locallyTruncated && lastEvent !== undefined
          ? lastEvent.seq
          : waitResult.nextSeq;
      const hasMore = waitResult.hasMore || locallyTruncated;
      // Defer terminal status/reason until all buffered events have been drained.
      const terminated = hasMore ? false : waitResult.terminated;
      const timedOut = hasMore ? false : waitResult.timedOut;
      const reason = hasMore ? null : maskOptionalText(waitResult.reason);

      return {
        action: "wait",
        available: true,
        activityId: waitResult.activityId,
        events,
        nextSeq,
        snapshotTail: waitResult.snapshotTail,
        hasMore,
        timedOut,
        terminated,
        gapDetected,
        reason,
        checkedAt,
      };
    } catch (cause) {
      this.checkAborted(signal);
      if (cause instanceof HostApiError && cause.statusCode === 404) {
        throw new ConsoleToolError("NOT_FOUND", cause.message, { cause });
      }
      const reason = formatL1UnavailableReason(cause);
      if (request.action === "list") {
        return { action: "list", available: false, reason, checkedAt };
      }
      return {
        action: request.action,
        available: false,
        activityId: request.activityId,
        reason,
        checkedAt,
      };
    }
  }

  async appsBindings(
    request?: L1AppsBindingsRequest,
    callSignal?: AbortSignal,
  ): Promise<L1AppsBindingsResponse> {
    const signal = this.resolveSignal(callSignal);
    const checkedAt = this.now().toISOString();
    try {
      const headCid =
        request?.root ??
        (await this.kernelClient.kernel.inspect({ signal })).headCid;

      const appsOffset = request?.appsOffset ?? 0;
      const appsLimit = Math.min(
        request?.appsLimit ?? DEFAULT_APPS_BINDINGS_LIMIT,
        MAX_APPS_BINDINGS_LIMIT,
      );
      const bindingsOffset = request?.bindingsOffset ?? 0;
      const bindingsLimit = Math.min(
        request?.bindingsLimit ?? DEFAULT_APPS_BINDINGS_LIMIT,
        MAX_APPS_BINDINGS_LIMIT,
      );

      const [appsScan, openScan] = await Promise.all([
        listDirectoryAll(this.kernelClient, headCid, "/ipab/apps", signal),
        listDirectoryAll(this.kernelClient, headCid, "/ipab/open", signal),
      ]);

      let truncatedScan = appsScan.truncated || openScan.truncated;
      const aliasesByCid = new Map<string, string[]>();
      const allApps: RegisteredAppDto[] = appsScan.entries
        .map((entry) => {
          const isBundle = entry.kind === "bundle";
          if (isBundle) {
            const list = aliasesByCid.get(entry.cid) ?? [];
            list.push(entry.name);
            aliasesByCid.set(entry.cid, list);
          }
          return {
            name: entry.name,
            path: `/ipab/apps/${entry.name}`,
            cid: entry.cid,
            kind: entry.kind,
            status: isBundle ? ("ok" as const) : ("mismatch" as const),
            issue: isBundle
              ? null
              : `Expected bundle node under /ipab/apps, found ${entry.kind}.`,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));

      for (const aliases of aliasesByCid.values()) {
        aliases.sort((a, b) => a.localeCompare(b));
      }

      let fallback: FallbackBindingDto = {
        present: false,
        path: "/ipab/open/fallback",
        targetCid: null,
        kind: null,
        matchedAliases: [],
        status: "unset",
        issue: null,
      };

      const rawBindingEntries: {
        readonly schema: string;
        readonly path: string;
        readonly entry: Entry;
      }[] = [];

      for (const entry of openScan.entries) {
        if (entry.name === "fallback") {
          const matchedAliases = aliasesByCid.get(entry.cid) ?? [];
          const isBundle = entry.kind === "bundle";
          const status = !isBundle
            ? "mismatch"
            : matchedAliases.length > 0
              ? "matched"
              : "unregistered";
          const issue = !isBundle
            ? `Fallback target is ${entry.kind}, expected bundle.`
            : matchedAliases.length === 0
              ? "Fallback CID is not registered under /ipab/apps/*."
              : null;
          fallback = {
            present: true,
            path: "/ipab/open/fallback",
            targetCid: entry.cid,
            kind: entry.kind,
            matchedAliases,
            status,
            issue,
          };
        } else if (entry.name === "schemas" && entry.kind === "directory") {
          const nested = await listDirectoryAll(
            this.kernelClient,
            headCid,
            "/ipab/open/schemas",
            signal,
          );
          if (nested.truncated) truncatedScan = true;
          for (const sub of nested.entries) {
            rawBindingEntries.push({
              schema: sub.name,
              path: `/ipab/open/schemas/${sub.name}`,
              entry: sub,
            });
          }
        } else {
          rawBindingEntries.push({
            schema: entry.name,
            path: `/ipab/open/${entry.name}`,
            entry,
          });
        }
      }

      const allBindings: SchemaBindingDto[] = rawBindingEntries
        .map(({ schema, path: entryPath, entry }) => {
          const matchedAliases = aliasesByCid.get(entry.cid) ?? [];
          const isBundle = entry.kind === "bundle";
          const status = !isBundle
            ? ("mismatch" as const)
            : matchedAliases.length > 0
              ? ("matched" as const)
              : ("unregistered" as const);
          const issue = !isBundle
            ? `Binding target is ${entry.kind}, expected bundle.`
            : matchedAliases.length === 0
              ? "Bound target CID is not registered under /ipab/apps/*."
              : null;
          return {
            schema,
            path: entryPath,
            targetCid: entry.cid,
            kind: entry.kind,
            matchedAliases,
            status,
            issue,
          };
        })
        .sort((a, b) => a.schema.localeCompare(b.schema));

      const appsPage = allApps.slice(appsOffset, appsOffset + appsLimit);
      const bindingsPage = allBindings.slice(
        bindingsOffset,
        bindingsOffset + bindingsLimit,
      );

      return {
        headCid,
        apps: appsPage,
        totalApps: allApps.length,
        appsOffset,
        appsLimit,
        appsHasMore: appsOffset + appsPage.length < allApps.length,
        bindings: bindingsPage,
        totalBindings: allBindings.length,
        bindingsOffset,
        bindingsLimit,
        bindingsHasMore:
          bindingsOffset + bindingsPage.length < allBindings.length,
        fallback,
        truncatedScan,
        checkedAt,
      };
    } catch (cause) {
      throw classifyKernelError(cause, signal);
    }
  }
}
