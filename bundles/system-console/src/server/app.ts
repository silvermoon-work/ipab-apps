import type { KernelApp } from "@ipab/app-sdk";
import {
  createMcpAppServer,
  createMcpKernelApp,
  defineMcpApp,
  parseAppCidFromArgv,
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
  MCP_CONSOLE_ASSET_PATH,
  sessionKillInputSchema,
  sessionQueryInputSchema,
  sessionStopInputSchema,
  trustOverviewInputSchema,
  uiAssetChunkInputSchema,
  type UiAssetChunkResponse,
} from "../shared/model.js";
import {
  ConsoleEventTracker,
  SystemConsoleService,
  classifyKernelError,
} from "./host.js";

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

export function stripIpabHostMarkers(argv: readonly string[]): string[] {
  return argv.filter((arg) => !IPAB_HOST_MARKER_PATTERN.test(arg));
}

export function parseConsoleArgv(
  argv: readonly string[],
  explicitAppCid?: string,
): string {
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
  if (!parsed.appCid) {
    throw new ConsoleToolError(
      "INVALID_ARGUMENT",
      'System Console requires "--app-cid <cid>".',
    );
  }
  return parsed.appCid;
}

function okResult(structuredContent: object): McpAppToolResult {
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
  readonly readAppAsset?: ReadAppAsset;
}

export function createSystemConsoleMcpServer(
  options: CreateSystemConsoleMcpServerOptions,
): McpServer {
  const { service, readAppAsset } = options;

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
          "Read current kernel event invalidation versions and stream health.",
        inputSchema: emptyInputSchema,
        visibility: ["app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: () => okResult(service.events()),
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
  return createMcpKernelApp({
    createServer: (ctx) => {
      const appCid = parseConsoleArgv(ctx.argv, ctx.appCid);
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
      return createSystemConsoleMcpServer({
        service,
        ...(ctx.readAppAsset ? { readAppAsset: ctx.readAppAsset } : {}),
      });
    },
    onStop: async () => {
      await activeTracker?.stop();
      activeTracker = undefined;
    },
  });
}
