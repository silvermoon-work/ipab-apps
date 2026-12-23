import { createHash } from "node:crypto";
import {
  MAX_INLINE_SESSION_MODEL_BYTES,
  WEBAPP_DATA_CHUNK_BYTES,
  type WebAppAssetChunkResponse,
} from "../shared/chunking.js";
import type { WebAppAsset, WebAppModel } from "../shared/model.js";

interface StoredAssetChunks {
  readonly bundleCid: string;
  readonly path: string;
  readonly totalBytes: number;
  readonly sha256: string;
  readonly chunks: readonly string[];
}

export function measureSessionStateModelBytes(model: unknown): number {
  const modelJson = JSON.stringify({ model });
  const envelope = JSON.stringify({
    content: [{ type: "text", text: modelJson }],
    structuredContent: { model },
  });
  return Buffer.byteLength(envelope, "utf8");
}

function rawBytesForAsset(asset: WebAppAsset): Buffer {
  return asset.encoding === "utf8"
    ? Buffer.from(asset.content, "utf8")
    : Buffer.from(asset.content, "base64");
}

function splitBase64Chunks(
  bytes: Buffer,
  chunkSize: number,
): readonly string[] {
  if (bytes.byteLength === 0) return [""];
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    chunks.push(bytes.subarray(offset, offset + chunkSize).toString("base64"));
  }
  return chunks;
}

export class WebAppContentStore {
  private activeBundleCid: string | null = null;
  private readonly entries = new Map<string, StoredAssetChunks>();

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.activeBundleCid = null;
    this.entries.clear();
  }

  indexModel(
    model: WebAppModel,
    maxInlineBytes = MAX_INLINE_SESSION_MODEL_BYTES,
  ): WebAppModel {
    this.clear();
    this.activeBundleCid = model.bundleCid;

    if (measureSessionStateModelBytes(model) <= maxInlineBytes) {
      return model;
    }

    const indexedAssets: WebAppAsset[] = [...model.assets];
    const order = indexedAssets
      .map((asset, index) => ({ index, contentLen: asset.content.length }))
      .filter((item) => item.contentLen > 0)
      .sort((a, b) => b.contentLen - a.contentLen);

    for (const { index } of order) {
      const asset = indexedAssets[index]!;
      const raw = rawBytesForAsset(asset);
      const sha256 = createHash("sha256").update(raw).digest("hex");
      const chunks = splitBase64Chunks(raw, WEBAPP_DATA_CHUNK_BYTES);
      this.entries.set(asset.path, {
        bundleCid: model.bundleCid,
        path: asset.path,
        totalBytes: raw.byteLength,
        sha256,
        chunks,
      });
      indexedAssets[index] = {
        path: asset.path,
        mimeType: asset.mimeType,
        encoding: asset.encoding,
        content: "",
        sizeBytes: asset.sizeBytes,
        chunked: true,
        chunkCount: chunks.length,
        contentSha256: sha256,
      };
      const candidate: WebAppModel = {
        ...model,
        assets: indexedAssets,
      };
      if (measureSessionStateModelBytes(candidate) <= maxInlineBytes) {
        return candidate;
      }
    }

    const finalModel: WebAppModel = {
      ...model,
      assets: indexedAssets,
    };
    if (measureSessionStateModelBytes(finalModel) > maxInlineBytes) {
      this.clear();
      throw new Error(
        `Web App model index exceeds MCP Apps payload budget (${String(maxInlineBytes)} bytes)`,
      );
    }
    return finalModel;
  }

  readChunk(
    currentBundleCid: string,
    path: string,
    part: number,
  ): WebAppAssetChunkResponse {
    if (this.activeBundleCid !== currentBundleCid) {
      throw new Error(
        `No indexed Web App assets available for bundle "${currentBundleCid}"`,
      );
    }
    const entry = this.entries.get(path);
    if (!entry) {
      throw new Error(`Web App asset chunk not found for "${path}"`);
    }
    if (!Number.isInteger(part) || part < 0 || part >= entry.chunks.length) {
      throw new RangeError(
        `Web App asset chunk ${String(part)} out of range for "${path}" (count=${String(entry.chunks.length)})`,
      );
    }
    return {
      bundleCid: entry.bundleCid,
      path: entry.path,
      part,
      count: entry.chunks.length,
      totalBytes: entry.totalBytes,
      sha256: entry.sha256,
      dataBase64: entry.chunks[part]!,
    };
  }
}
