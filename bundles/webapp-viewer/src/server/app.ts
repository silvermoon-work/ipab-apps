import type { BundleType } from "@ipab/bundle/data";
import {
  defineViewer,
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
import { loadWebApp } from "./load.js";

export { supportedTypes } from "@ipab/viewer-sdk";

export const VIEW_URI = "ui://ipab-webapp-viewer/viewer" as const;
export const VIEW_ASSET = "resources/mcp/viewer.html" as const;

export const webAppBundleType: BundleType = webAppSchema;

const emptyInputSchema = z.object({}).strict();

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

export const webAppViewer = defineViewer<WebAppModel>({
  name: "ipab-webapp-viewer",
  version: "0.0.0",
  model: webAppModelSchema,
  codecs: [webAppCodec],
  queries: {
    show_web_app: showWebAppQuery,
    read_descriptor: readDescriptorQuery,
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
