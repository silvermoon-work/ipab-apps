import { createHash } from "node:crypto";
import {
  MAX_INLINE_SESSION_MODEL_BYTES,
  TEMPLATE_DATA_CHUNK_BYTES,
  type TemplateFileChunkResponse,
} from "../shared/chunking.js";
import type {
  TemplateBundleViewData,
  TemplateProjectFile,
} from "../shared/model.js";

interface StoredTemplateFileChunks {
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

function rawBytesForFile(file: TemplateProjectFile): Buffer {
  return file.encoding === "utf8"
    ? Buffer.from(file.content, "utf8")
    : Buffer.from(file.content, "base64");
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

export class TemplateContentStore {
  private activeBundleCid: string | null = null;
  private readonly entries = new Map<string, StoredTemplateFileChunks>();

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.activeBundleCid = null;
    this.entries.clear();
  }

  indexModel(
    model: TemplateBundleViewData,
    maxInlineBytes = MAX_INLINE_SESSION_MODEL_BYTES,
  ): TemplateBundleViewData {
    this.clear();
    const bundleCid = model.cid ?? "";
    this.activeBundleCid = bundleCid;

    if (measureSessionStateModelBytes(model) <= maxInlineBytes) {
      return model;
    }

    const indexedFiles: TemplateProjectFile[] = [...model.files];
    const order = indexedFiles
      .map((file, index) => ({
        index,
        contentLen: file.truncated ? 0 : file.content.length,
      }))
      .filter((item) => item.contentLen > 0)
      .sort((a, b) => b.contentLen - a.contentLen);

    for (const { index } of order) {
      const file = indexedFiles[index]!;
      const raw = rawBytesForFile(file);
      const sha256 = createHash("sha256").update(raw).digest("hex");
      const chunks = splitBase64Chunks(raw, TEMPLATE_DATA_CHUNK_BYTES);
      this.entries.set(file.sourcePath, {
        bundleCid,
        path: file.sourcePath,
        totalBytes: raw.byteLength,
        sha256,
        chunks,
      });
      indexedFiles[index] = {
        sourcePath: file.sourcePath,
        outputPath: file.outputPath,
        isLiquid: file.isLiquid,
        encoding: file.encoding,
        content: "",
        sizeBytes: file.sizeBytes,
        truncated: file.truncated,
        chunked: true,
        chunkCount: chunks.length,
        contentSha256: sha256,
      };
      const candidate: TemplateBundleViewData = {
        ...model,
        files: indexedFiles,
      };
      if (measureSessionStateModelBytes(candidate) <= maxInlineBytes) {
        return candidate;
      }
    }

    this.clear();
    throw new Error(
      `Template model index exceeds MCP Apps payload budget (${String(maxInlineBytes)} bytes)`,
    );
  }

  readChunk(
    currentBundleCid: string,
    path: string,
    part: number,
  ): TemplateFileChunkResponse {
    if (this.activeBundleCid !== currentBundleCid) {
      throw new Error(
        `No indexed template files available for bundle "${currentBundleCid}"`,
      );
    }
    const entry = this.entries.get(path);
    if (!entry) {
      throw new Error(`Template file chunk not found for "${path}"`);
    }
    if (!Number.isInteger(part) || part < 0 || part >= entry.chunks.length) {
      throw new RangeError(
        `Template file chunk ${String(part)} out of range for "${path}" (count=${String(entry.chunks.length)})`,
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
