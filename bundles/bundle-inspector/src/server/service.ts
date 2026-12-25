import { KernelApiError, type KernelClient } from "@ipab/kernel-client";
import type { Readable } from "node:stream";
import { ZodError } from "zod";
import { decodeStrictUtf8Slice, formatHexDump } from "../shared/format.js";
import {
  BINARY_HEX_PREVIEW_BYTES,
  InspectorToolError,
  MAX_CORRUPT_MANIFEST_PREVIEW_BYTES,
  MAX_LIST_LIMIT,
  MAX_SLICE_BYTES,
  MAX_UNRANGED_STREAM_BYTES,
  joinRelativePath,
  normalizeRelativePath,
  toKernelPath,
  type InspectRootResponse,
  type ListChildrenInput,
  type ListChildrenResponse,
  type ManifestDiagnostic,
  type ReadSliceInput,
  type ReadSliceResponse,
} from "../shared/model.js";

export type InspectorKernelClient = Pick<
  KernelClient,
  "content" | "downloadFile"
>;

export function combineAbortSignals(
  first?: AbortSignal,
  second?: AbortSignal,
): AbortSignal | undefined {
  if (!first) return second;
  if (!second) return first;
  return AbortSignal.any([first, second]);
}

export function classifyInspectorError(
  cause: unknown,
  signal?: AbortSignal,
): InspectorToolError {
  if (cause instanceof InspectorToolError) {
    return cause;
  }
  if (
    signal?.aborted ||
    (cause instanceof Error && cause.name === "AbortError")
  ) {
    return new InspectorToolError("ABORTED", "Operation was aborted.");
  }
  if (cause instanceof ZodError) {
    const first = cause.issues[0];
    const where =
      first && first.path.length > 0 ? `${first.path.join(".")}: ` : "";
    return new InspectorToolError(
      "INVALID_ARGUMENT",
      `${where}${first?.message ?? "Invalid tool arguments."}`,
    );
  }
  if (cause instanceof KernelApiError) {
    if (cause.httpStatus === 404 || cause.code.includes("notFound")) {
      return new InspectorToolError("NOT_FOUND", cause.message, {
        kernelCode: cause.code,
      });
    }
    if (cause.httpStatus === 400 || cause.httpStatus === 416) {
      return new InspectorToolError("INVALID_ARGUMENT", cause.message, {
        kernelCode: cause.code,
      });
    }
    return new InspectorToolError("KERNEL_UNAVAILABLE", cause.message, {
      kernelCode: cause.code,
    });
  }
  if (cause instanceof Error) {
    return new InspectorToolError("INTERNAL_ERROR", cause.message);
  }
  return new InspectorToolError("INTERNAL_ERROR", String(cause));
}

function parseOptionalU64(raw: string): number | null {
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 0) {
    return null;
  }
  return num;
}

async function readBoundedStreamRange(
  stream: Readable,
  skipBytes: number,
  maxBytes: number,
): Promise<{ readonly bytes: Uint8Array; readonly hadExtraByte: boolean }> {
  const chunks: Buffer[] = [];
  let skipped = 0;
  let collected = 0;
  let hadExtraByte = false;

  try {
    for await (const rawChunk of stream) {
      const buf = Buffer.isBuffer(rawChunk)
        ? rawChunk
        : Buffer.from(rawChunk as Uint8Array);
      let pos = 0;

      if (skipped < skipBytes) {
        const remainingSkip = skipBytes - skipped;
        if (buf.byteLength <= remainingSkip) {
          skipped += buf.byteLength;
          continue;
        }
        pos = remainingSkip;
        skipped = skipBytes;
      }

      const available = buf.byteLength - pos;
      if (available <= 0) {
        continue;
      }
      const need = maxBytes - collected;
      if (available <= need) {
        chunks.push(buf.subarray(pos));
        collected += available;
      } else {
        chunks.push(buf.subarray(pos, pos + need));
        collected = maxBytes;
        hadExtraByte = true;
        break;
      }
    }
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }

  const combined =
    chunks.length === 0
      ? new Uint8Array(0)
      : chunks.length === 1
        ? new Uint8Array(
            chunks[0]!.buffer,
            chunks[0]!.byteOffset,
            chunks[0]!.byteLength,
          )
        : new Uint8Array(Buffer.concat(chunks, collected));
  return { bytes: combined, hadExtraByte };
}

export interface BundleInspectorServiceOptions {
  readonly client: InspectorKernelClient;
  readonly rootCid: string;
  readonly targetName?: string;
  readonly signal?: AbortSignal;
}

export class BundleInspectorService {
  private readonly client: InspectorKernelClient;
  readonly rootCid: string;
  private readonly targetName?: string | undefined;
  private readonly defaultSignal?: AbortSignal | undefined;

  constructor(options: BundleInspectorServiceOptions) {
    this.client = options.client;
    this.rootCid = options.rootCid;
    this.targetName = options.targetName;
    this.defaultSignal = options.signal;
  }

  private resolveSignal(signal?: AbortSignal): AbortSignal | undefined {
    return combineAbortSignals(this.defaultSignal, signal);
  }

  private async tryReadCorruptManifestPreview(
    signal?: AbortSignal,
  ): Promise<string | null> {
    try {
      const download = await this.client.downloadFile({
        target: { root: this.rootCid, path: "/.bundle.yaml" },
        range: { start: 0, end: MAX_CORRUPT_MANIFEST_PREVIEW_BYTES - 1 },
        ...(signal ? { signal } : {}),
      });
      const { bytes } = await readBoundedStreamRange(
        download.stream,
        0,
        MAX_CORRUPT_MANIFEST_PREVIEW_BYTES,
      );
      const decoded = decodeStrictUtf8Slice(bytes, false);
      return decoded.encoding === "utf-8"
        ? decoded.text
        : formatHexDump(bytes, BINARY_HEX_PREVIEW_BYTES);
    } catch {
      return null;
    }
  }

  private async tryReadHeadHexPreview(
    kernelPath: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    try {
      const download = await this.client.downloadFile({
        target: { root: this.rootCid, path: kernelPath },
        range: { start: 0, end: BINARY_HEX_PREVIEW_BYTES - 1 },
        ...(signal ? { signal } : {}),
      });
      const { bytes } = await readBoundedStreamRange(
        download.stream,
        0,
        BINARY_HEX_PREVIEW_BYTES,
      );
      return bytes.byteLength > 0
        ? formatHexDump(bytes, BINARY_HEX_PREVIEW_BYTES)
        : null;
    } catch {
      return null;
    }
  }

  async inspectRoot(signal?: AbortSignal): Promise<InspectRootResponse> {
    const effectiveSignal = this.resolveSignal(signal);
    const inspected = await this.client.content.inspect(
      { target: { root: this.rootCid, path: "/" } },
      effectiveSignal ? { signal: effectiveSignal } : undefined,
    );
    const { node } = inspected;

    if (node.kind === "bundle") {
      return {
        rootCid: this.rootCid,
        kind: "bundle",
        readOnly: true,
        size: null,
        entries: node.entries,
        title: node.manifest.title,
        description: node.manifest.description,
        entry: node.manifest.entry,
        type: node.manifest.type,
        typeCid: node.tid,
        manifestCid: node.manifestCid,
        preview: node.manifest.preview,
        manifestDiagnostic: {
          status: "valid",
          message: null,
        },
      };
    }

    if (node.kind === "directory") {
      let manifestDiagnostic: ManifestDiagnostic;
      if (node.invalidManifest) {
        const rawPreview =
          await this.tryReadCorruptManifestPreview(effectiveSignal);
        manifestDiagnostic = {
          status: "corrupt",
          message:
            "Bundle manifest (.bundle.yaml) is invalid or corrupt; directory tree remains browsable.",
          rawPreview,
        };
      } else {
        manifestDiagnostic = {
          status: "missing",
          message: "Ordinary UnixFS directory (no .bundle.yaml manifest).",
        };
      }
      return {
        rootCid: this.rootCid,
        kind: "directory",
        readOnly: true,
        size: null,
        entries: node.entries,
        title: null,
        description: null,
        entry: null,
        type: null,
        typeCid: null,
        manifestCid: null,
        preview: null,
        manifestDiagnostic,
      };
    }

    return {
      rootCid: this.rootCid,
      kind: node.kind,
      ...(node.kind === "file" && this.targetName !== undefined
        ? { targetName: this.targetName }
        : {}),
      readOnly: true,
      size: node.size,
      entries: null,
      title: null,
      description: null,
      entry: null,
      type: null,
      typeCid: null,
      manifestCid: null,
      preview: null,
      manifestDiagnostic: {
        status: "missing",
        message:
          node.kind === "file" ? "Standalone UnixFS file." : "Raw IPLD block.",
      },
    };
  }

  async listChildren(
    input: ListChildrenInput,
    signal?: AbortSignal,
  ): Promise<ListChildrenResponse> {
    const relPath = normalizeRelativePath(input.path);
    if (input.limit < 1 || input.limit > MAX_LIST_LIMIT) {
      throw new InspectorToolError(
        "INVALID_ARGUMENT",
        `limit must be between 1 and ${String(MAX_LIST_LIMIT)}.`,
      );
    }
    const effectiveSignal = this.resolveSignal(signal);
    const page = await this.client.content.list(
      {
        target: { root: this.rootCid, path: toKernelPath(relPath) },
        after: input.cursor ?? null,
        limit: input.limit,
      },
      effectiveSignal ? { signal: effectiveSignal } : undefined,
    );

    const entries = page.entries.map((entry) => ({
      name: entry.name,
      path: joinRelativePath(relPath, entry.name),
      cid: entry.cid,
      kind: entry.kind,
    }));

    return {
      rootCid: this.rootCid,
      path: relPath,
      cid: page.cid,
      entries,
      nextCursor: page.next,
      hasMore: page.next !== null,
    };
  }

  async readSlice(
    input: ReadSliceInput,
    signal?: AbortSignal,
  ): Promise<ReadSliceResponse> {
    const relPath = normalizeRelativePath(input.path);
    if (input.offset < 0 || !Number.isSafeInteger(input.offset)) {
      throw new InspectorToolError(
        "INVALID_ARGUMENT",
        "offset must be a non-negative safe integer.",
      );
    }
    if (
      input.length < 1 ||
      input.length > MAX_SLICE_BYTES ||
      !Number.isSafeInteger(input.length)
    ) {
      throw new InspectorToolError(
        "INVALID_ARGUMENT",
        `length must be between 1 and ${String(MAX_SLICE_BYTES)} bytes.`,
      );
    }

    const effectiveSignal = this.resolveSignal(signal);
    const kernelPath = toKernelPath(relPath);
    const inspected = await this.client.content.inspect(
      { target: { root: this.rootCid, path: kernelPath } },
      effectiveSignal ? { signal: effectiveSignal } : undefined,
    );

    if (inspected.node.kind !== "file" && inspected.node.kind !== "block") {
      throw new InspectorToolError(
        "UNSUPPORTED_KIND",
        `Cannot read byte slice of ${inspected.node.kind} at "${relPath || "/"}". Use list_children instead.`,
      );
    }

    const totalLength = parseOptionalU64(inspected.node.size);
    if (totalLength !== null && input.offset >= totalLength) {
      return {
        rootCid: this.rootCid,
        path: relPath,
        cid: inspected.cid,
        kind: inspected.node.kind,
        offset: input.offset,
        requestedLength: input.length,
        actualLength: 0,
        totalLength,
        encoding: "utf-8",
        text: "",
        dataBase64: "",
        hexPreview: null,
        truncated: false,
        nextOffset: null,
      };
    }

    const effectiveLength =
      totalLength !== null
        ? Math.min(input.length, totalLength - input.offset)
        : input.length;

    const download = await this.client.downloadFile({
      target: { root: this.rootCid, path: kernelPath },
      range: { start: input.offset, end: input.offset + effectiveLength - 1 },
      ...(effectiveSignal ? { signal: effectiveSignal } : {}),
    });

    let sliceBytes: Uint8Array;
    let streamHadMore: boolean;

    if (download.status === 206) {
      const read = await readBoundedStreamRange(
        download.stream,
        0,
        effectiveLength,
      );
      sliceBytes = read.bytes;
      streamHadMore = read.hadExtraByte;
    } else {
      if (input.offset + effectiveLength > MAX_UNRANGED_STREAM_BYTES) {
        if (!download.stream.destroyed) {
          download.stream.destroy();
        }
        throw new InspectorToolError(
          "LIMIT_EXCEEDED",
          `Target stream does not support Range requests and requested end offset (${String(input.offset + effectiveLength)}) exceeds bounded streaming cap (${String(MAX_UNRANGED_STREAM_BYTES)} bytes).`,
        );
      }
      const read = await readBoundedStreamRange(
        download.stream,
        input.offset,
        effectiveLength,
      );
      sliceBytes = read.bytes;
      streamHadMore = read.hadExtraByte;
    }

    const hasMoreBytes =
      totalLength !== null
        ? input.offset + sliceBytes.byteLength < totalLength
        : streamHadMore;

    const decoded = decodeStrictUtf8Slice(sliceBytes, hasMoreBytes);
    const finalBytes =
      decoded.consumedBytes < sliceBytes.byteLength
        ? sliceBytes.subarray(0, decoded.consumedBytes)
        : sliceBytes;
    const actualLength = finalBytes.byteLength;
    const truncated =
      totalLength !== null
        ? input.offset + actualLength < totalLength
        : streamHadMore || decoded.consumedBytes < sliceBytes.byteLength;

    let hexPreview: string | null = null;
    if (decoded.encoding === "binary") {
      hexPreview =
        input.offset === 0
          ? formatHexDump(finalBytes, BINARY_HEX_PREVIEW_BYTES)
          : await this.tryReadHeadHexPreview(kernelPath, effectiveSignal);
    }

    return {
      rootCid: this.rootCid,
      path: relPath,
      cid: inspected.cid,
      kind: inspected.node.kind,
      offset: input.offset,
      requestedLength: input.length,
      actualLength,
      totalLength,
      encoding: decoded.encoding,
      text: decoded.text,
      dataBase64: Buffer.from(
        finalBytes.buffer,
        finalBytes.byteOffset,
        finalBytes.byteLength,
      ).toString("base64"),
      hexPreview,
      truncated,
      nextOffset: truncated ? input.offset + actualLength : null,
    };
  }
}
