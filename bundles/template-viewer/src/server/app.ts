import type { KernelApp } from "@ipab/app-sdk";
import type { BundleType } from "@ipab/bundle";
import { createMcpKernelApp } from "@ipab/mcp-apps-sdk";
import {
  createKernelBundleLoader,
  createViewerMcpServer,
  createViewerSession,
  defineViewer,
  parseViewerInput,
  type SchemaParser,
  type ViewerCodec,
  type ViewerDefinition,
  type ViewerQuery,
} from "@ipab/viewer-sdk";
import { z } from "zod";
import templateSchema from "../../schemas/template.json" with { type: "json" };
import {
  initialTemplateViewState,
  isTemplateBundleViewData,
  orderedParameterNames,
  type TemplateBundleViewData,
} from "../shared/model.js";
import { TemplateContentStore } from "./chunk-store.js";
import { loadTemplateBundle } from "./load.js";

export { supportedTypes } from "@ipab/viewer-sdk";

export const VIEWER_RESOURCE_URI = "ui://ipab-template-viewer/viewer" as const;
export const MCP_VIEWER_ASSET_PATH = "resources/mcp/viewer.html" as const;
export const VIEW_ASSET_DIR = "resources/mcp" as const;

export const templateBundleType: BundleType = templateSchema;

export type UiAssetReader = (path: string) => Promise<Uint8Array | string>;

interface UiChunkManifest {
  readonly chunked: boolean;
  readonly count: number;
  readonly totalBytes: number;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function readAssetText(
  readAsset: UiAssetReader,
  path: string,
): Promise<string> {
  const value = await readAsset(path);
  return typeof value === "string" ? value : utf8Decoder.decode(value);
}

export async function readUiAssetChunk(
  part: number,
  readAsset: UiAssetReader,
): Promise<{
  readonly part: number;
  readonly count: number;
  readonly totalBytes: number;
  readonly dataBase64: string;
}> {
  const manifest = JSON.parse(
    await readAssetText(readAsset, `${VIEW_ASSET_DIR}/ui-manifest.json`),
  ) as UiChunkManifest;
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

export const templateViewDataModel: SchemaParser<TemplateBundleViewData> = {
  parse(value) {
    if (!isTemplateBundleViewData(value)) {
      throw new Error("Invalid template viewer payload.");
    }
    return value;
  },
};

const emptyInputSchema = z.object({}).strict();
const uiAssetChunkInputSchema = z
  .object({
    part: z.number().int().min(0),
  })
  .strict();
const templateFileChunkInputSchema = z
  .object({
    path: z.string().min(1).max(1024),
    part: z.number().int().min(0),
  })
  .strict();

export const templateViewStateSchema = z
  .object({
    inputs: z.record(z.string(), z.string()),
    selectedPath: z.string(),
    viewMode: z.enum(["rendered", "source", "split"]),
    shell: z.enum(["powershell", "posix"]),
    targetDir: z.string(),
  })
  .strict();

export function createTemplateCodec(
  contentStore?: TemplateContentStore,
): ViewerCodec<TemplateBundleViewData> {
  return {
    type: templateBundleType,
    async load(bundle, ctx) {
      const model = await loadTemplateBundle(bundle, ctx);
      return contentStore ? contentStore.indexModel(model) : model;
    },
  };
}

export const templateCodec: ViewerCodec<TemplateBundleViewData> =
  createTemplateCodec();

export function summarizeTemplate(
  data: TemplateBundleViewData,
  bundleCid: string,
  revision: number,
): {
  readonly text: string;
  readonly structuredContent: Record<string, unknown>;
} {
  const parameterNames = orderedParameterNames(data.definition);
  const liquidCount = data.files.filter((file) => file.isLiquid).length;
  const text = [
    `Template: ${data.title}`,
    `Bundle CID: ${bundleCid}`,
    `Mode: read-only (revision ${String(revision)})`,
    `Parameters (${String(parameterNames.length)}): ${parameterNames.join(", ")}`,
    `Files (${String(data.files.length)}, ${String(liquidCount)} Liquid): ${data.files.map((file) => file.outputPath).join(", ")}`,
  ].join("\n");

  const structuredContent: Record<string, unknown> = {
    title: data.title,
    bundleCid,
    revision,
    readOnly: true,
    parameterNames,
    fileCount: data.files.length,
    liquidCount,
    model: data,
  };
  return { text, structuredContent };
}

export const showTemplateQuery: ViewerQuery<
  TemplateBundleViewData,
  Record<string, never>
> = {
  description:
    "Render the read-only IPAB Project Template viewer and return a concise structured summary.",
  input: emptyInputSchema,
  viewUri: VIEWER_RESOURCE_URI,
  execute(model, _input, ctx) {
    const { text, structuredContent } = summarizeTemplate(
      model,
      model.cid ?? "",
      ctx.revision,
    );
    return {
      content: [{ type: "text", text }],
      structuredContent: { ...structuredContent, summary: text },
    };
  },
};

export const readTemplateQuery: ViewerQuery<
  TemplateBundleViewData,
  Record<string, never>
> = {
  description:
    "Read the validated Project Template definition and project files.",
  input: emptyInputSchema,
  execute: (model) => ({ content: [], structuredContent: { model } }),
};

export function createUiAssetChunkQuery(
  readAsset: UiAssetReader,
): ViewerQuery<TemplateBundleViewData, { readonly part: number }> {
  return {
    description:
      "Read one base64-encoded chunk of the Template Viewer MCP App HTML bundle.",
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

export function createReadTemplateChunkQuery(
  contentStore: TemplateContentStore,
): ViewerQuery<
  TemplateBundleViewData,
  { readonly path: string; readonly part: number }
> {
  return {
    description:
      "Read one base64-encoded chunk of an indexed project template file.",
    input: templateFileChunkInputSchema,
    execute(model, input) {
      const chunk = contentStore.readChunk(
        model.cid ?? "",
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

export function createTemplateViewer(
  readAsset?: UiAssetReader,
  contentStore: TemplateContentStore = new TemplateContentStore(),
): ViewerDefinition<TemplateBundleViewData> {
  return defineViewer<TemplateBundleViewData>({
    name: "ipab-template-viewer",
    version: "0.0.0",
    model: templateViewDataModel,
    codecs: [createTemplateCodec(contentStore)],
    queries: {
      show_template: showTemplateQuery,
      read_template: readTemplateQuery,
      read_template_chunk: createReadTemplateChunkQuery(contentStore),
      ...(readAsset
        ? { ui_asset_chunk: createUiAssetChunkQuery(readAsset) }
        : {}),
    },
    views: [
      {
        resourceUri: VIEWER_RESOURCE_URI,
        name: "viewer",
        description:
          "Read-only interactive IPAB Project Template viewer with live Liquid preview.",
        entry: MCP_VIEWER_ASSET_PATH,
      },
    ],
    viewState: {
      schema: templateViewStateSchema,
      initial: (model: Readonly<TemplateBundleViewData>) =>
        initialTemplateViewState(model),
      description:
        "Interactive template preview state (parameter inputs, selected output file, Liquid view mode, CLI shell syntax, and output directory).",
    },
  });
}

export const templateViewer = createTemplateViewer();

export function createTemplateViewerKernelApp(): KernelApp {
  return createMcpKernelApp({
    createServer: async (ctx) => {
      const { bundleCid } = parseViewerInput(ctx.argv);
      const loader = createKernelBundleLoader(ctx.kernel.client);
      const contentStore = new TemplateContentStore();
      const viewer = createTemplateViewer(ctx.readAppAsset, contentStore);
      const session = await createViewerSession({
        viewer,
        bundleCid,
        loader,
        signal: ctx.kernel.signal,
      });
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
