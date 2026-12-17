import { encodeSchema } from "@ipab/bundle/data";
import type { ViewerBundleReader } from "@ipab/viewer-sdk";
import webAppType from "../content/.bundle-type.json" with { type: "json" };

export const CID =
  "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
export const descriptor = "version: 1\ntitle: Demo\nentry: web/index.html\n";

export function streamOf(
  value: string | Uint8Array,
): ReadableStream<Uint8Array> {
  const bytes =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

export async function makeBundle(
  files: Record<string, string | Uint8Array> = {},
): Promise<ViewerBundleReader> {
  const data: Record<string, string | Uint8Array> = {
    "app.yaml": descriptor,
    "web/index.html": "<!doctype html><h1>Demo</h1>",
    ...files,
  };
  return {
    cid: CID,
    typeCid: (await encodeSchema(webAppType)).cid.toString(),
    type: webAppType,
    manifest: {
      title: "Demo",
      description: "",
      entry: "app.yaml",
      type: ".bundle-type.json",
    },
    files: Object.keys(data),
    readFile(path) {
      const value = data[path];
      if (value === undefined) throw new Error(`Missing fixture file: ${path}`);
      return Promise.resolve(streamOf(value));
    },
  };
}
