import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { KernelApp } from "@ipab/app-sdk";
import type { KernelClient } from "@ipab/kernel-client";
import {
  MAX_MCP_APP_ASSET_BYTES,
  createAppAssetReader,
  createMcpAppServer,
  createMcpKernelApp,
  defineMcpApp,
  normalizeAssetPath,
  parseAppCidFromArgv,
  validateAppCid,
  type McpAppToolResult,
  type ReadAppAsset,
} from "@ipab/mcp-apps-sdk";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CONSOLE_ASSET_DIR,
  CONSOLE_VIEW_URI,
  ConsoleToolError,
  contentBrowseInputSchema,
  emptyInputSchema,
  l1ActivitiesInputSchema,
  l1AppsBindingsInputSchema,
  l1HostStatusInputSchema,
  l1ServicesInputSchema,
  MCP_CONSOLE_ASSET_PATH,
  sessionKillInputSchema,
  sessionQueryInputSchema,
  sessionStopInputSchema,
  trustOverviewInputSchema,
  uiAssetChunkInputSchema,
  type UiAssetChunkResponse,
} from "../shared/model.js";
import { MAX_MCP_PAYLOAD_BYTES, jsonUtf8ByteLength } from "../shared/redact.js";
import {
  ConsoleEventTracker,
  SystemConsoleService,
  classifyKernelError,
  combineAbortSignals,
} from "./host.js";
import {
  L1EventTracker,
  SystemConsoleL1Service,
  createReadOnlyL1Client,
  deriveL1EndpointFromKernelEndpoint,
} from "./l1.js";

export type UiAssetReader = (
  path: string,
  options?: { readonly signal?: AbortSignal },
) => Promise<Uint8Array | string>;

interface UiChunkManifest {
  readonly chunked: boolean;
  readonly count: number;
  readonly totalBytes: number;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function readAssetText(
  readAsset: UiAssetReader,
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const value = await readAsset(path, signal ? { signal } : undefined);
  return typeof value === "string" ? value : utf8Decoder.decode(value);
}

export async function readUiAssetChunk(
  part: number,
  readAsset: UiAssetReader,
  signal?: AbortSignal,
): Promise<UiAssetChunkResponse> {
  const manifest = JSON.parse(
    await readAssetText(
      readAsset,
      `${CONSOLE_ASSET_DIR}/ui-manifest.json`,
      signal,
    ),
  ) as UiChunkManifest;
  if (!manifest.chunked || part < 0 || part >= manifest.count) {
    throw new ConsoleToolError(
      "INVALID_ARGUMENT",
      `UI asset chunk ${String(part)} out of range (count=${String(manifest.count)}).`,
    );
  }
  const dataBase64 = await readAssetText(
    readAsset,
    `${CONSOLE_ASSET_DIR}/ui-chunk-${String(part)}.b64`,
    signal,
  );
  return {
    part,
    count: manifest.count,
    totalBytes: manifest.totalBytes,
    dataBase64,
  };
}

const IPAB_HOST_MARKER_PATTERN = /^--ipab-[a-z0-9][a-z0-9-]*(?:=.*)?$/;
const IPAB_RUN_ID_PREFIX = "--ipab-run-id=";
const IPAB_ACTIVITY_ID_PREFIX = "--ipab-activity-id=";

export function stripIpabHostMarkers(argv: readonly string[]): string[] {
  return argv.filter((arg) => !IPAB_HOST_MARKER_PATTERN.test(arg));
}

export function parseConsoleArgv(
  argv: readonly string[],
  explicitAppCid?: string,
): string | null {
  const parsed = parseAppCidFromArgv(
    stripIpabHostMarkers(argv),
    explicitAppCid,
  );
  if (parsed.restArgv.length > 0) {
    throw new ConsoleToolError(
      "INVALID_ARGUMENT",
      `Unexpected system-console arguments: ${parsed.restArgv.join(" ")}`,
    );
  }
  return parsed.appCid ?? null;
}

function findMarkerArg(
  argv: readonly string[],
  prefix: string,
): string | undefined {
  return argv.find(
    (arg) => arg.startsWith(prefix) && arg.length > prefix.length,
  );
}

function sameArgv(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

type ListedProcess = Awaited<
  ReturnType<KernelClient["session"]["list"]>
>["processes"][number];

function uniqueValidatedAppCid(
  processes: readonly ListedProcess[],
): string | null {
  const unique = new Set<string>();
  for (const proc of processes) {
    try {
      unique.add(validateAppCid(proc.appCid));
    } catch {
      return null;
    }
  }
  if (unique.size !== 1) {
    return null;
  }
  for (const cid of unique) {
    return cid;
  }
  return null;
}

export async function resolveFallbackAppCid(options: {
  readonly client: KernelClient;
  readonly argv: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly signal?: AbortSignal;
}): Promise<string | null> {
  const envCid = options.env?.["IPAB_APP_CID"]?.trim();
  if (envCid) {
    try {
      return validateAppCid(envCid);
    } catch {
      // Ignore malformed env fallback and continue to runtime session lookup.
    }
  }

  let processes: readonly ListedProcess[];
  try {
    const listed = await options.client.session.list(
      options.signal ? { signal: options.signal } : undefined,
    );
    processes = listed.processes;
  } catch {
    return null;
  }

  const live = processes.filter((proc) => proc.state.kind === "running");
  const candidates = live.length > 0 ? live : processes;

  const runMarker = findMarkerArg(options.argv, IPAB_RUN_ID_PREFIX);
  if (runMarker) {
    const resolved = uniqueValidatedAppCid(
      candidates.filter((proc) => proc.argv.includes(runMarker)),
    );
    if (resolved) {
      return resolved;
    }
  }

  const activityMarker = findMarkerArg(options.argv, IPAB_ACTIVITY_ID_PREFIX);
  if (activityMarker) {
    const resolved = uniqueValidatedAppCid(
      candidates.filter((proc) => proc.argv.includes(activityMarker)),
    );
    if (resolved) {
      return resolved;
    }
  }

  return uniqueValidatedAppCid(
    candidates.filter((proc) => sameArgv(proc.argv, options.argv)),
  );
}

export function createLocalAppAssetReader(
  bundleRootDir: string,
  defaultSignal?: AbortSignal,
): ReadAppAsset {
  const resolvedRoot = path.resolve(bundleRootDir);
  return async (assetPath, options) => {
    const normalized = normalizeAssetPath(assetPath);
    const fullPath = path.resolve(resolvedRoot, normalized);
    const signal = combineAbortSignals(defaultSignal, options?.signal);
    const buf = await readFile(fullPath, signal ? { signal } : undefined);
    if (buf.byteLength > MAX_MCP_APP_ASSET_BYTES) {
      throw new ConsoleToolError(
        "LIMIT_EXCEEDED",
        `App asset "${normalized}" exceeds ${String(MAX_MCP_APP_ASSET_BYTES)} bytes.`,
      );
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
}

function okResult(structuredContent: object): McpAppToolResult {
  const bytes = jsonUtf8ByteLength(structuredContent);
  if (bytes > MAX_MCP_PAYLOAD_BYTES) {
    throw new ConsoleToolError(
      "LIMIT_EXCEEDED",
      `Tool response payload (${String(bytes)} UTF-8 bytes) exceeds MCP frame limit (${String(MAX_MCP_PAYLOAD_BYTES)} bytes). Use smaller pagination limits.`,
    );
  }
  return {
    content: [],
    structuredContent: structuredContent as Record<string, unknown>,
  };
}

function errorResult(cause: unknown, signal?: AbortSignal): McpAppToolResult {
  const err = classifyKernelError(cause, signal);
  return {
    isError: true,
    content: [{ type: "text", text: `${err.code}: ${err.message}` }],
    structuredContent: {
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    },
  };
}

export interface CreateSystemConsoleMcpServerOptions {
  readonly service: SystemConsoleService;
  readonly l1Service?: SystemConsoleL1Service;
  readonly readAppAsset?: ReadAppAsset;
}

export function createSystemConsoleMcpServer(
  options: CreateSystemConsoleMcpServerOptions,
): McpServer {
  const { service, l1Service, readAppAsset } = options;

  const mcpApp = defineMcpApp({
    serverInfo: {
      name: "ipab-system-console",
      version: "0.0.0",
    },
    assetRoot: CONSOLE_ASSET_DIR,
    views: [
      {
        resourceUri: CONSOLE_VIEW_URI,
        name: "IPAB System Console",
        description:
          "IPAB microkernel observability and session control console.",
        assetEntry: "console.html",
        prefersBorder: false,
      },
    ],
    tools: [
      {
        name: "kernel_overview",
        description:
          "Ping and inspect the IPAB microkernel (ABI version, implementation, deviceId, headCid, cursor, and event status).",
        inputSchema: emptyInputSchema,
        visibility: ["model", "app"],
        viewUri: CONSOLE_VIEW_URI,
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (_input, toolCtx) => {
          try {
            return okResult(await service.kernelOverview(toolCtx.signal));
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "console_events",
        description:
          "Read current kernel and L1 host event invalidation versions and stream health.",
        inputSchema: emptyInputSchema,
        visibility: ["app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: () =>
          okResult({
            ...service.events(),
            ...(l1Service ? { l1: l1Service.eventsSnapshot() } : {}),
          }),
      },
      {
        name: "content_browse",
        description:
          "Browse, inspect, probe, or preview content from a pinned root CID.",
        inputSchema: contentBrowseInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            const parsed = contentBrowseInputSchema.parse(input);
            return okResult(
              await service.contentBrowse(parsed, toolCtx.signal),
            );
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "session_query",
        description:
          "List sessions, inspect a session snapshot, or read bounded session logs.",
        inputSchema: sessionQueryInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            const parsed = sessionQueryInputSchema.parse(input);
            return okResult(await service.sessionQuery(parsed, toolCtx.signal));
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "session_stop",
        description:
          "Request graceful stop of a running session after explicit target confirmation.",
        inputSchema: sessionStopInputSchema,
        visibility: ["model", "app"],
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          openWorldHint: false,
        },
        handler: async (input, toolCtx) => {
          try {
            const parsed = sessionStopInputSchema.parse(input);
            return okResult(
              await service.sessionStop(
                parsed.sessionId,
                parsed.confirmSessionId,
                toolCtx.signal,
              ),
            );
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "session_kill",
        description:
          "Force-kill a session after explicit target and kill confirmation.",
        inputSchema: sessionKillInputSchema,
        visibility: ["model", "app"],
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          openWorldHint: false,
        },
        handler: async (input, toolCtx) => {
          try {
            const parsed = sessionKillInputSchema.parse(input);
            return okResult(
              await service.sessionKill(
                parsed.sessionId,
                parsed.confirmSessionId,
                parsed.confirmKill,
                toolCtx.signal,
              ),
            );
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "trust_overview",
        description:
          "Inspect trust authority/roster, list paginated decision evidence, or evaluate app trust.",
        inputSchema: trustOverviewInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            const parsed = trustOverviewInputSchema.parse(input);
            return okResult(
              await service.trustOverview(parsed, toolCtx.signal),
            );
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "l1_host_status",
        description:
          "Read-only L1 Host status: watchdog, gateway/remote endpoint state, trustUnavailable, shutdownFence, and L1 event stream health.",
        inputSchema: l1HostStatusInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (_input, toolCtx) => {
          try {
            if (!l1Service) {
              return okResult({
                available: false,
                reason: "L1 Host service is not configured.",
                events: {
                  available: false,
                  mode: "unavailable",
                  version: 0,
                  connected: false,
                  stale: false,
                  servicesVersion: 0,
                  activitiesVersion: 0,
                  gatewayVersion: 0,
                  lastCursor: null,
                  lastEventAt: null,
                  lastError: "L1 Host service is not configured.",
                },
                checkedAt: new Date().toISOString(),
              });
            }
            return okResult(await l1Service.hostStatus(toolCtx.signal));
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "l1_services",
        description:
          "Read-only L1 Host Services observability: paginated list or inspect one service (enabled, authorized, desired, runtime, backoff, activeRun).",
        inputSchema: l1ServicesInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            const parsed = l1ServicesInputSchema.parse(input);
            if (!l1Service) {
              return okResult(
                parsed.action === "inspect"
                  ? {
                      action: "inspect",
                      available: false,
                      serviceId: parsed.serviceId,
                      reason: "L1 Host service is not configured.",
                      checkedAt: new Date().toISOString(),
                    }
                  : {
                      action: "list",
                      available: false,
                      reason: "L1 Host service is not configured.",
                      checkedAt: new Date().toISOString(),
                    },
              );
            }
            return okResult(await l1Service.services(parsed, toolCtx.signal));
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "l1_activities",
        description:
          "Read-only L1 Host Activities and Handoff Notes observability: list, inspect, read_logs, note_history, or bounded read-only wait.",
        inputSchema: l1ActivitiesInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            const parsed = l1ActivitiesInputSchema.parse(input);
            if (!l1Service) {
              return okResult(
                parsed.action === "list"
                  ? {
                      action: "list",
                      available: false,
                      reason: "L1 Host service is not configured.",
                      checkedAt: new Date().toISOString(),
                    }
                  : {
                      action: parsed.action,
                      available: false,
                      activityId: parsed.activityId,
                      reason: "L1 Host service is not configured.",
                      checkedAt: new Date().toISOString(),
                    },
              );
            }
            return okResult(await l1Service.activities(parsed, toolCtx.signal));
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "l1_apps_bindings",
        description:
          "Read-only L0 namespace scan of registered Apps (/ipab/apps/*) and Schema Bindings (/ipab/open/* + fallback) under one pinned headCid.",
        inputSchema: l1AppsBindingsInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            const parsed = l1AppsBindingsInputSchema.parse(input);
            if (!l1Service) {
              throw new ConsoleToolError(
                "INTERNAL_ERROR",
                "Apps & Bindings service is not configured.",
              );
            }
            return okResult(
              await l1Service.appsBindings(parsed, toolCtx.signal),
            );
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "ui_asset_chunk",
        description: "Read a fixed build-time UI asset chunk.",
        inputSchema: uiAssetChunkInputSchema,
        visibility: ["app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            if (!readAppAsset) {
              throw new ConsoleToolError(
                "INTERNAL_ERROR",
                `App asset reader is unavailable for ${MCP_CONSOLE_ASSET_PATH}.`,
              );
            }
            const parsed = uiAssetChunkInputSchema.parse(input);
            return okResult(
              await readUiAssetChunk(parsed.part, readAppAsset, toolCtx.signal),
            );
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
    ],
  });

  return createMcpAppServer(mcpApp, {
    ...(readAppAsset ? { readAppAsset } : {}),
  });
}

export function createSystemConsoleKernelApp(): KernelApp {
  let activeTracker: ConsoleEventTracker | undefined;
  let activeL1Tracker: L1EventTracker | undefined;
  return createMcpKernelApp({
    createServer: async (ctx) => {
      const parsedAppCid = parseConsoleArgv(ctx.argv, ctx.appCid);
      const appCid =
        parsedAppCid ??
        (await resolveFallbackAppCid({
          client: ctx.kernel.client,
          argv: ctx.kernel.argv,
          env: process.env,
          signal: ctx.kernel.signal,
        }));
      const readAppAsset =
        ctx.readAppAsset ??
        (appCid
          ? createAppAssetReader(ctx.kernel.client, appCid, {
              signal: ctx.kernel.signal,
            })
          : createLocalAppAssetReader(
              path.dirname(fileURLToPath(import.meta.url)),
              ctx.kernel.signal,
            ));
      activeTracker = new ConsoleEventTracker({
        client: ctx.kernel.client,
        signal: ctx.kernel.signal,
        onDiagnostic: (message) => {
          process.stderr.write(`[system-console] ${message}\n`);
        },
      });
      const service = new SystemConsoleService({
        client: ctx.kernel.client,
        signal: ctx.kernel.signal,
        appCid,
        events: activeTracker,
      });

      const l1Endpoint = deriveL1EndpointFromKernelEndpoint(
        process.env["IPAB_KERNEL_ENDPOINT"],
      );
      const l1Client = l1Endpoint ? createReadOnlyL1Client(l1Endpoint) : null;
      activeL1Tracker = new L1EventTracker({
        signal: ctx.kernel.signal,
        available: l1Client !== null,
        onDiagnostic: (message) => {
          process.stderr.write(`[system-console] ${message}\n`);
        },
      });
      if (l1Client) {
        activeL1Tracker.start(l1Client);
      }
      const l1Service = new SystemConsoleL1Service({
        kernelClient: ctx.kernel.client,
        l1Client,
        l1Events: activeL1Tracker,
        signal: ctx.kernel.signal,
      });

      return createSystemConsoleMcpServer({
        service,
        l1Service,
        readAppAsset,
      });
    },
    onStop: async () => {
      await activeTracker?.stop();
      await activeL1Tracker?.waitForExit();
      activeTracker = undefined;
      activeL1Tracker = undefined;
    },
  });
}
