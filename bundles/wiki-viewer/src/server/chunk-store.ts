import {
  chunkTextToBase64Parts,
  DEFAULT_CHUNK_BYTES,
  type ChunkedContentMeta,
} from "../shared/chunking.js";

export interface StoredPageChunks {
  readonly contentKey: string;
  readonly path: string;
  readonly revision: number;
  readonly meta: ChunkedContentMeta;
  readonly parts: readonly string[];
}

export class WikiPageChunkStore {
  private readonly entries = new Map<string, StoredPageChunks>();
  private readonly keyByPathAndRev = new Map<string, string>();
  private readonly maxEntries: number;
  private readonly chunkBytes: number;

  constructor(options?: { maxEntries?: number; chunkBytes?: number }) {
    this.maxEntries = options?.maxEntries ?? 64;
    this.chunkBytes = options?.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  }

  put(path: string, revision: number, rawContent: string): StoredPageChunks {
    const lookup = `${String(revision)}:${path}`;
    const existingKey = this.keyByPathAndRev.get(lookup);
    if (existingKey) {
      const existing = this.entries.get(existingKey);
      if (existing) return existing;
    }

    const chunked = chunkTextToBase64Parts(rawContent, this.chunkBytes);
    const contentKey = `r${String(revision)}-${chunked.meta.sha256.slice(0, 16)}`;
    const record: StoredPageChunks = {
      contentKey,
      path,
      revision,
      meta: chunked.meta,
      parts: chunked.parts,
    };

    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.entries.get(oldestKey);
        this.entries.delete(oldestKey);
        if (evicted) {
          this.keyByPathAndRev.delete(
            `${String(evicted.revision)}:${evicted.path}`,
          );
        }
      }
    }

    this.entries.set(contentKey, record);
    this.keyByPathAndRev.set(lookup, contentKey);
    return record;
  }

  readPart(
    contentKey: string,
    part: number,
  ): {
    contentKey: string;
    path: string;
    revision: number;
    part: number;
    partCount: number;
    totalBytes: number;
    sha256: string;
    dataBase64: string;
  } {
    const entry = this.entries.get(contentKey);
    if (!entry) {
      throw new Error(`Unknown or expired page chunk key: ${contentKey}`);
    }
    if (!Number.isInteger(part) || part < 0 || part >= entry.parts.length) {
      throw new Error(
        `Page chunk part out of range: ${String(part)} (partCount=${String(entry.parts.length)})`,
      );
    }
    return {
      contentKey: entry.contentKey,
      path: entry.path,
      revision: entry.revision,
      part,
      partCount: entry.parts.length,
      totalBytes: entry.meta.totalBytes,
      sha256: entry.meta.sha256,
      dataBase64: entry.parts[part] ?? "",
    };
  }

  clear(): void {
    this.entries.clear();
    this.keyByPathAndRev.clear();
  }
}
