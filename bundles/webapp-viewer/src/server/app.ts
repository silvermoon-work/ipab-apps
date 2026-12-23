import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleType } from "@ipab/bundle";
import { createMcpKernelApp } from "@ipab/mcp-apps-sdk";
import {
  createKernelBundleLoader,
  createViewerMcpServer,
  createViewerSession,
  defineViewer,
  parseViewerInput,
  type ViewerCodec,
  type ViewerQuery,
} from "@ipab/viewer-sdk";
import { z } from "zod";
import webAppSchema from "../../content/.bundle-type.json" with { type: "json" };
import {
  webAppModelSchema,
  webAppViewStateSchema,
  type WebAppModel,
} from "../shared/model.js";
import { WebAppContentStore } from "./chunk-store.js";
import { loadWebApp } from "./load.js";
import {
  guardViewerSessionPayloadBudget,
  MAX_KERNEL_PAYLOAD_BYTES,
  MAX_SAFE_RESPONSE_BYTES,
  measureJsonRpcToolResultBytes,
} from "./session-budget.js";

export { supportedTypes } from "@ipab/viewer-sdk";
export {
  guardViewerSessionPayloadBudget,
  MAX_KERNEL_PAYLOAD_BYTES,
  MAX_SAFE_RESPONSE_BYTES,
  measureJsonRpcToolResultBytes,
};

export const VIEW_URI = "ui://ipab-webapp-viewer/viewer" as const;
export const VIEW_ASSET = "resources/mcp/viewer.html" as const;
export const VIEW_ASSET_DIR = "resources/mcp" as const;

export type UiAssetReader = (
  relativePath: string,
) => Promise<Uint8Array | string>;

export const webAppBundleType: BundleType = webAppSchema;

const emptyInputSchema = z.object({}).strict();
const uiAssetChunkInputSchema = z
  .object({
    part: z.number().int().min(0),
  })
  .strict();
const readAssetChunkInputSchema = z
  .object({
    path: z.string().min(1).max(1024),
    part: z.number().int().min(0),
  })
  .strict();

interface UiChunkManifest {
  readonly chunked: boolean;
  readonly count: number;
  readonly totalBytes: number;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function readAssetText(
  readAsset: UiAssetReader,
  relativePath: string,
): Promise<string> {
  const raw = await readAsset(relativePath);
  return typeof raw === "string" ? raw : utf8Decoder.decode(raw);
}

export async function readUiAssetChunk(
  part: number,
  readAsset: UiAssetReader = (relPath) =>
    readFile(resolve(dirname(fileURLToPath(import.meta.url)), relPath), "utf8"),
): Promise<{
  readonly part: number;
  readonly count: number;
  readonly totalBytes: number;
  readonly dataBase64: string;
}> {
  const manifestRaw = await readAssetText(
    readAsset,
    `${VIEW_ASSET_DIR}/ui-manifest.json`,
  );
  const manifest = JSON.parse(manifestRaw) as UiChunkManifest;
  if (!manifest.chunked || part < 0 || part >= manifest.count) {
    throw new RangeError(
      `UI asset chunk ${String(part)} out of range (count=${String(manifest.count)})`,
    );
  }
  const dataBase64 = await readAssetText(
    readAsset,
    `${VIEW_ASSET_DIR}/ui-chunk-${String(part)}.b64`,
  );
  return {
    part,
    count: manifest.count,
    totalBytes: manifest.totalBytes,
    dataBase64,
  };
}

export const webAppCodec: ViewerCodec<WebAppModel> = {
  type: webAppBundleType,
  load: (bundle, ctx) => loadWebApp(bundle, ctx),
};

export function summarizeWebApp(model: WebAppModel): {
  readonly text: string;
  readonly structuredContent: Record<string, unknown>;
} {
  const pages = model.assets
    .filter((asset) => asset.mimeType.startsWith("text/html"))
    .map((asset) => asset.path);
  const text = [
    `Web App: ${model.descriptor.title}`,
    `Entry: ${model.descriptor.entry}`,
    `Bundle CID: ${model.bundleCid}`,
    `Assets: ${String(model.assets.length)} (${String(model.totalBytes)} bytes)`,
  ].join("\n");
  return {
    text,
    structuredContent: {
      version: model.descriptor.version,
      title: model.descriptor.title,
      entry: model.descriptor.entry,
      bundleCid: model.bundleCid,
      readOnly: true,
      pages,
      assetCount: model.assets.length,
      totalBytes: model.totalBytes,
    },
  };
}

export const showWebAppQuery: ViewerQuery<
  WebAppModel,
  Record<string, never>
> = {
  description:
    "Open the isolated Bundle-local static Web App and return a concise summary.",
  input: emptyInputSchema,
  viewUri: VIEW_URI,
  execute(model) {
    const { text, structuredContent } = summarizeWebApp(model);
    return {
      content: [{ type: "text", text }],
      structuredContent,
    };
  },
};

export const readDescriptorQuery: ViewerQuery<
  WebAppModel,
  Record<string, never>
> = {
  description:
    "Read the validated Web App descriptor, HTML pages, and static asset summary.",
  input: emptyInputSchema,
  execute(model) {
    const { structuredContent } = summarizeWebApp(model);
    return {
      content: [],
      structuredContent,
    };
  },
};

export function createUiAssetChunkQuery(
  readAsset?: UiAssetReader,
): ViewerQuery<WebAppModel, { readonly part: number }> {
  return {
    description:
      "Read one base64 chunk of the bundled Web App viewer HTML document.",
    input: uiAssetChunkInputSchema,
    async execute(_model, input) {
      const chunk = await readUiAssetChunk(input.part, readAsset);
      return {
        content: [],
        structuredContent: { ...chunk },
      };
    },
  };
}

export function createReadAssetChunkQuery(
  contentStore: WebAppContentStore,
): ViewerQuery<WebAppModel, { readonly path: string; readonly part: number }> {
  return {
    description:
      "Read one base64 data chunk of an indexed Web App asset in the active session.",
    input: readAssetChunkInputSchema,
    execute(model, input) {
      const chunk = contentStore.readChunk(
        model.bundleCid,
        input.path,
        input.part,
      );
      return {
        content: [],
        structuredContent: { ...chunk },
      };
    },
  };
}

export const uiAssetChunkQuery = createUiAssetChunkQuery();

export function createWebAppViewer(
  readAsset?: UiAssetReader,
  contentStore = new WebAppContentStore(),
) {
  const codec: ViewerCodec<WebAppModel> = {
    type: webAppBundleType,
    load: async (bundle, ctx) =>
      contentStore.indexModel(await loadWebApp(bundle, ctx)),
  };
  return defineViewer<WebAppModel>({
    name: "ipab-webapp-viewer",
    version: "0.0.0",
    model: webAppModelSchema,
    codecs: [codec],
    queries: {
      show_web_app: showWebAppQuery,
      read_descriptor: readDescriptorQuery,
      ui_asset_chunk: createUiAssetChunkQuery(readAsset),
      read_asset_chunk: createReadAssetChunkQuery(contentStore),
    },
    views: [
      {
        resourceUri: VIEW_URI,
        name: "webapp-viewer",
        description: "Isolated Bundle-local static Web App viewer.",
        entry: VIEW_ASSET,
      },
    ],
    viewState: {
      schema: webAppViewStateSchema,
      initial: (model: Readonly<WebAppModel>) => ({
        currentPage: model.descriptor.entry,
      }),
      description:
        "Active HTML page path displayed in the isolated Web App viewer.",
    },
  });
}

export const webAppViewer = createWebAppViewer();

const IPAB_HOST_MARKER_PATTERN = /^--ipab-[a-z0-9][a-z0-9-]*(?:=.*)?$/;

export function stripIpabHostMarkers(argv: readonly string[]): string[] {
  return argv.filter((arg) => !IPAB_HOST_MARKER_PATTERN.test(arg));
}

export function parseWebAppViewerArgv(argv: readonly string[]) {
  return parseViewerInput(stripIpabHostMarkers(argv));
}

export function createWebAppKernelApp() {
  return createMcpKernelApp({
    createServer: async (ctx) => {
      const { bundleCid } = parseWebAppViewerArgv(ctx.argv);
      const loader = createKernelBundleLoader(ctx.kernel.client);
      const contentStore = new WebAppContentStore();
      const viewer = createWebAppViewer(ctx.readAppAsset, contentStore);
      const session = guardViewerSessionPayloadBudget(
        await createViewerSession({
          viewer,
          bundleCid,
          loader,
          signal: ctx.kernel.signal,
        }),
      );
      const onAbort = () => {
        contentStore.clear();
        void session.close().catch((error: unknown) => {
          console.error(error);
        });
      };
      ctx.kernel.signal.addEventListener("abort", onAbort, { once: true });
      const server = createViewerMcpServer(viewer, session, {
        ...(ctx.readAppAsset !== undefined
          ? { readAppAsset: ctx.readAppAsset }
          : {}),
      });
      const origClose = server.close.bind(server);
      server.close = async () => {
        ctx.kernel.signal.removeEventListener("abort", onAbort);
        contentStore.clear();
        await session.close();
        await origClose();
      };
      return server;
    },
  });
}
