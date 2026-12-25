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
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jsonUtf8ByteLength } from "../shared/format.js";
import {
  INSPECTOR_ASSET_DIR,
  INSPECTOR_VIEW_URI,
  InspectorToolError,
  MAX_JSON_RPC_MESSAGE_BYTES,
  MAX_MCP_PAYLOAD_BYTES,
  MCP_INSPECTOR_ASSET_PATH,
  emptyInputSchema,
  listChildrenInputSchema,
  readSliceInputSchema,
  uiAssetChunkInputSchema,
  type UiAssetChunkResponse,
} from "../shared/model.js";
import {
  BundleInspectorService,
  classifyInspectorError,
  combineAbortSignals,
} from "./service.js";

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
  assetPath: string,
  signal?: AbortSignal,
): Promise<string> {
  const value = await readAsset(assetPath, signal ? { signal } : undefined);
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
      `${INSPECTOR_ASSET_DIR}/ui-manifest.json`,
      signal,
    ),
  ) as UiChunkManifest;
  if (!manifest.chunked || part < 0 || part >= manifest.count) {
    throw new InspectorToolError(
      "INVALID_ARGUMENT",
      `UI asset chunk ${String(part)} out of range (count=${String(manifest.count)}).`,
    );
  }
  const dataBase64 = await readAssetText(
    readAsset,
    `${INSPECTOR_ASSET_DIR}/ui-chunk-${String(part)}.b64`,
    signal,
  );
  return {
    part,
    count: manifest.count,
    totalBytes: manifest.totalBytes,
    dataBase64,
  };
}

const IPAB_HOST_MARKER_PATTERN = /^--ipab-[a-z0-9][a-z0-9-]*(?:=.*)?$/s;
const IPAB_RUN_ID_PREFIX = "--ipab-run-id=";
const IPAB_ACTIVITY_ID_PREFIX = "--ipab-activity-id=";
const IPAB_TARGET_NAME_PREFIX = "--ipab-target-name=";
const TARGET_NAME_PREFIX = "--target-name=";

export function stripIpabHostMarkers(argv: readonly string[]): string[] {
  return argv.filter((arg) => !IPAB_HOST_MARKER_PATTERN.test(arg));
}

export interface ParsedInspectorArgv {
  readonly rootCid: string;
  readonly appCid: string | null;
  readonly targetName?: string;
}

export function parseInspectorArgv(
  argv: readonly string[],
  explicitAppCid?: string,
): ParsedInspectorArgv {
  const parsed = parseAppCidFromArgv(
    stripIpabHostMarkers(argv),
    explicitAppCid,
  );
  const launchNames = argv
    .filter((arg) => arg.startsWith(IPAB_TARGET_NAME_PREFIX))
    .map((arg) => arg.slice(IPAB_TARGET_NAME_PREFIX.length));
  const names =
    launchNames.length > 0
      ? launchNames
      : parsed.restArgv
          .filter((arg) => arg.startsWith(TARGET_NAME_PREFIX))
          .map((arg) => arg.slice(TARGET_NAME_PREFIX.length));
  const [targetName] = names;
  if (
    names.length > 1 ||
    (targetName !== undefined &&
      (!targetName ||
        targetName === "." ||
        targetName === ".." ||
        targetName.includes("/") ||
        targetName.includes("\\")))
  ) {
    throw new InspectorToolError(
      "INVALID_ARGUMENT",
      "Expected a single filename in the target name metadata.",
    );
  }
  const positional = parsed.restArgv.filter((arg) => !arg.startsWith("-"));
  const unknownFlags = parsed.restArgv.filter(
    (arg) =>
      arg.startsWith("-") &&
      !arg.startsWith(TARGET_NAME_PREFIX) &&
      arg !== "--read-only" &&
      arg !== "--readonly" &&
      arg !== "--read-only=true" &&
      arg !== "--readonly=true",
  );
  if (unknownFlags.length > 0) {
    throw new InspectorToolError(
      "INVALID_ARGUMENT",
      `Unexpected bundle-inspector flags: ${unknownFlags.join(" ")}`,
    );
  }
  if (positional.length !== 1) {
    throw new InspectorToolError(
      "INVALID_ARGUMENT",
      positional.length === 0
        ? "Missing required target CID argument for bundle-inspector."
        : `Expected exactly one target CID argument, got ${String(positional.length)}.`,
    );
  }
  const rawRootCid = positional[0]!;
  let rootCid: string;
  try {
    rootCid = validateAppCid(rawRootCid);
  } catch (err) {
    throw new InspectorToolError(
      "INVALID_ARGUMENT",
      `Invalid target CID "${rawRootCid}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return {
    rootCid,
    appCid: parsed.appCid ?? null,
    ...(targetName !== undefined ? { targetName } : {}),
  };
}

function findMarkerArg(
  argv: readonly string[],
  prefix: string,
): string | undefined {
  return argv.find(
    (arg) => arg.startsWith(prefix) && arg.length > prefix.length,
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
    candidates.filter(
      (proc) =>
        proc.argv.length === options.argv.length &&
        proc.argv.every((value, idx) => value === options.argv[idx]),
    ),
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
      throw new InspectorToolError(
        "LIMIT_EXCEEDED",
        `App asset "${normalized}" exceeds ${String(MAX_MCP_APP_ASSET_BYTES)} bytes.`,
      );
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  };
}

export function okResult(structuredContent: object): McpAppToolResult {
  const payloadBytes = jsonUtf8ByteLength(structuredContent);
  const envelopeBytes = jsonUtf8ByteLength({
    jsonrpc: "2.0",
    id: 9_999_999,
    result: { content: [], structuredContent },
  });
  if (
    payloadBytes > MAX_MCP_PAYLOAD_BYTES ||
    envelopeBytes > MAX_JSON_RPC_MESSAGE_BYTES
  ) {
    throw new InspectorToolError(
      "LIMIT_EXCEEDED",
      `Tool response (${String(envelopeBytes)} UTF-8 bytes) exceeds MCP JSON-RPC frame limit (${String(MAX_JSON_RPC_MESSAGE_BYTES)} bytes). Use smaller slice length or pagination limit.`,
    );
  }
  return {
    content: [],
    structuredContent: structuredContent as Record<string, unknown>,
  };
}

function errorResult(cause: unknown, signal?: AbortSignal): McpAppToolResult {
  const err = classifyInspectorError(cause, signal);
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

export interface CreateBundleInspectorMcpServerOptions {
  readonly service: BundleInspectorService;
  readonly readAppAsset?: ReadAppAsset;
}

export function createBundleInspectorMcpServer(
  options: CreateBundleInspectorMcpServerOptions,
): McpServer {
  const { service, readAppAsset } = options;

  const mcpApp = defineMcpApp({
    serverInfo: {
      name: "ipab-bundle-inspector",
      version: "0.0.0",
    },
    assetRoot: INSPECTOR_ASSET_DIR,
    views: [
      {
        resourceUri: INSPECTOR_VIEW_URI,
        name: "IPAB Bundle Inspector",
        description:
          "Read-only fallback inspector for IPAB Bundles, UnixFS directories, files, and raw IPLD blocks.",
        assetEntry: "inspector.html",
        prefersBorder: false,
      },
    ],
    tools: [
      {
        name: "inspect_root",
        description:
          "Inspect the pinned root CID (kind, CID, bundle metadata, typeCid, and manifest diagnostics).",
        inputSchema: emptyInputSchema,
        visibility: ["model", "app"],
        viewUri: INSPECTOR_VIEW_URI,
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (_input, toolCtx) => {
          try {
            return okResult(await service.inspectRoot(toolCtx.signal));
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "list_children",
        description:
          "List children of a directory or bundle path under the pinned root (up to 100 entries per page).",
        inputSchema: listChildrenInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            const parsed = listChildrenInputSchema.parse(input);
            return okResult(await service.listChildren(parsed, toolCtx.signal));
          } catch (cause) {
            return errorResult(cause, toolCtx.signal);
          }
        },
      },
      {
        name: "read_slice",
        description:
          "Read a bounded byte slice (up to 16 KiB) of a file or raw block under the pinned root.",
        inputSchema: readSliceInputSchema,
        visibility: ["model", "app"],
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: async (input, toolCtx) => {
          try {
            const parsed = readSliceInputSchema.parse(input);
            return okResult(await service.readSlice(parsed, toolCtx.signal));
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
              throw new InspectorToolError(
                "INTERNAL_ERROR",
                `App asset reader is unavailable for ${MCP_INSPECTOR_ASSET_PATH}.`,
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

export async function createBundleInspectorServerForKernel(ctx: {
  readonly argv: readonly string[];
  readonly appCid?: string | undefined;
  readonly readAppAsset?: ReadAppAsset | undefined;
  readonly kernel: {
    readonly client: KernelClient;
    readonly argv: readonly string[];
    readonly signal?: AbortSignal | undefined;
  };
}): Promise<McpServer> {
  const parsed = parseInspectorArgv(ctx.argv, ctx.appCid);
  const appCid =
    parsed.appCid ??
    (await resolveFallbackAppCid({
      client: ctx.kernel.client,
      argv: ctx.kernel.argv,
      env: process.env,
      ...(ctx.kernel.signal ? { signal: ctx.kernel.signal } : {}),
    }));
  const readAppAsset =
    ctx.readAppAsset ??
    (appCid
      ? createAppAssetReader(ctx.kernel.client, appCid, {
          ...(ctx.kernel.signal ? { signal: ctx.kernel.signal } : {}),
        })
      : createLocalAppAssetReader(
          path.dirname(fileURLToPath(import.meta.url)),
          ctx.kernel.signal,
        ));

  const service = new BundleInspectorService({
    client: ctx.kernel.client,
    rootCid: parsed.rootCid,
    ...(parsed.targetName !== undefined
      ? { targetName: parsed.targetName }
      : {}),
    ...(ctx.kernel.signal ? { signal: ctx.kernel.signal } : {}),
  });

  return createBundleInspectorMcpServer({
    service,
    readAppAsset,
  });
}

export function createBundleInspectorKernelApp(): KernelApp {
  return createMcpKernelApp({
    createServer: (ctx) => createBundleInspectorServerForKernel(ctx),
  });
}
