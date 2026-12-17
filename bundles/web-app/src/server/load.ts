import { parseData, safePath } from "@ipab/bundle/data";
import { readViewerFile, type ViewerBundleReader } from "@ipab/viewer-sdk";
import {
  descriptorSchema,
  MAX_DESCRIPTOR_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  mimeTypeForPath,
  type WebAppAsset,
  type WebAppModel,
} from "../shared/model.js";
import {
  encodeStaticAssetUrl,
  tryMountStaticAssets,
  type StaticChannelHostLike,
} from "./static-content.js";

function isInlineCodeMime(mimeType: string): boolean {
  return (
    mimeType.startsWith("text/html") ||
    mimeType.startsWith("text/javascript") ||
    mimeType.startsWith("text/css")
  );
}

function isTextMime(mimeType: string): boolean {
  return (
    mimeType.startsWith("text/") ||
    mimeType.startsWith("application/json") ||
    mimeType === "image/svg+xml"
  );
}

function decodeUtf8IfPossible(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export async function loadWebApp(
  bundle: ViewerBundleReader,
  options: {
    readonly signal?: AbortSignal;
    readonly staticHost?: StaticChannelHostLike | null;
  } = {},
): Promise<WebAppModel> {
  const signal = options.signal;
  signal?.throwIfAborted();
  const readOptions = signal ? { signal } : {};

  const entryBytes = await readViewerFile(
    await bundle.readFile(bundle.manifest.entry, readOptions),
    MAX_DESCRIPTOR_BYTES,
    signal,
  );
  signal?.throwIfAborted();

  const descriptor = descriptorSchema.parse(
    parseData(entryBytes, bundle.type.contentType),
  );
  safePath(descriptor.entry);

  const isControlFile = (path: string): boolean =>
    path === ".bundle.yaml" ||
    path === bundle.manifest.type ||
    path === bundle.manifest.entry;

  if (
    isControlFile(descriptor.entry) ||
    !bundle.files.includes(descriptor.entry)
  ) {
    throw new Error(`Web App HTML entry does not exist: ${descriptor.entry}`);
  }

  const assetPaths = bundle.files
    .filter(
      (path) => !isControlFile(path) && mimeTypeForPath(path) !== undefined,
    )
    .sort();

  if (assetPaths.length > MAX_FILES) {
    throw new Error(`Web App exceeds ${String(MAX_FILES)} static files.`);
  }

  const staticMount = await tryMountStaticAssets(bundle.cid, {
    ...(options.staticHost !== undefined
      ? { context: options.staticHost }
      : {}),
    ...(signal ? { signal } : {}),
  });

  const assets: WebAppAsset[] = [];
  let totalBytes = 0;

  for (const path of assetPaths) {
    signal?.throwIfAborted();
    safePath(path);
    const mimeType = mimeTypeForPath(path)!;

    if (staticMount !== null && !isInlineCodeMime(mimeType)) {
      assets.push({
        path,
        mimeType,
        encoding: "url",
        content: encodeStaticAssetUrl(staticMount.baseUrl, path),
        sizeBytes: 0,
      });
      continue;
    }

    const rawBytes = await readViewerFile(
      await bundle.readFile(path, readOptions),
      Math.min(MAX_FILE_BYTES, MAX_TOTAL_BYTES - totalBytes),
      signal,
    );
    totalBytes += rawBytes.byteLength;

    if (isTextMime(mimeType)) {
      const text = decodeUtf8IfPossible(rawBytes);
      if (text !== null) {
        assets.push({
          path,
          mimeType,
          encoding: "utf8",
          content: text,
          sizeBytes: rawBytes.byteLength,
        });
        continue;
      }
      if (mimeType.startsWith("text/html")) {
        throw new Error(`Web App HTML file must be valid UTF-8: ${path}`);
      }
    }

    assets.push({
      path,
      mimeType,
      encoding: "base64",
      content: Buffer.from(rawBytes).toString("base64"),
      sizeBytes: rawBytes.byteLength,
    });
  }

  signal?.throwIfAborted();
  return {
    bundleCid: bundle.cid,
    descriptor,
    assets,
    totalBytes,
  };
}
