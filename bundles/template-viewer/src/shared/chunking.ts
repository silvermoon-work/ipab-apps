import { z } from "zod";
import type { TemplateBundleViewData, TemplateProjectFile } from "./model.js";

export const TEMPLATE_DATA_CHUNK_BYTES = 24 * 1024;
export const MAX_INLINE_SESSION_MODEL_BYTES = 40 * 1024;

export const templateFileChunkResponseSchema = z
  .object({
    bundleCid: z.string(),
    path: z.string().min(1).max(1024),
    part: z.number().int().min(0),
    count: z.number().int().positive(),
    totalBytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    dataBase64: z.string(),
  })
  .strict();

export type TemplateFileChunkResponse = z.infer<
  typeof templateFileChunkResponseSchema
>;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256Hex(data: Uint8Array): string {
  const bitLen = data.byteLength * 8;
  const paddedLen = Math.ceil((data.byteLength + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.byteLength] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x1_0000_0000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.byteLength; offset += step) {
    const slice = bytes.subarray(offset, offset + step);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function hasChunkedTemplateFiles(
  model: Readonly<TemplateBundleViewData>,
): boolean {
  return model.files.some((file) => file.chunked === true);
}

export async function hydrateTemplateModel(
  model: TemplateBundleViewData,
  fetchChunk: (path: string, part: number) => Promise<unknown>,
): Promise<TemplateBundleViewData> {
  if (!hasChunkedTemplateFiles(model)) return model;

  const expectedBundleCid = model.cid ?? "";
  const hydratedFiles: TemplateProjectFile[] = [];
  for (const file of model.files) {
    if (!file.chunked) {
      hydratedFiles.push(file);
      continue;
    }
    const chunkCount = file.chunkCount;
    const expectedSha = file.contentSha256;
    if (chunkCount === undefined || expectedSha === undefined) {
      throw new Error(
        `Chunked template file "${file.sourcePath}" is missing chunkCount or contentSha256`,
      );
    }

    const combined = new Uint8Array(file.sizeBytes);
    let written = 0;
    for (let part = 0; part < chunkCount; part += 1) {
      const raw = await fetchChunk(file.sourcePath, part);
      const parsed = templateFileChunkResponseSchema.parse(raw);
      if (
        parsed.bundleCid !== expectedBundleCid ||
        parsed.path !== file.sourcePath ||
        parsed.part !== part ||
        parsed.count !== chunkCount ||
        parsed.totalBytes !== file.sizeBytes ||
        parsed.sha256 !== expectedSha
      ) {
        throw new Error(
          `Template chunk metadata mismatch for "${file.sourcePath}" part ${String(part)}`,
        );
      }
      const bytes = decodeBase64ToBytes(parsed.dataBase64);
      if (written + bytes.byteLength > file.sizeBytes) {
        throw new Error(
          `Template file "${file.sourcePath}" reassembled bytes exceed declared sizeBytes (${String(file.sizeBytes)})`,
        );
      }
      combined.set(bytes, written);
      written += bytes.byteLength;
    }

    if (written !== file.sizeBytes) {
      throw new Error(
        `Template file "${file.sourcePath}" reassembled ${String(written)} bytes, expected ${String(file.sizeBytes)}`,
      );
    }
    const actualSha = sha256Hex(combined);
    if (actualSha !== expectedSha) {
      throw new Error(
        `Template file "${file.sourcePath}" SHA-256 mismatch (expected ${expectedSha}, got ${actualSha})`,
      );
    }

    const content =
      file.encoding === "utf8"
        ? utf8Decoder.decode(combined)
        : encodeBytesToBase64(combined);
    hydratedFiles.push({
      sourcePath: file.sourcePath,
      outputPath: file.outputPath,
      isLiquid: file.isLiquid,
      encoding: file.encoding,
      content,
      sizeBytes: file.sizeBytes,
      truncated: file.truncated,
    });
  }

  return {
    ...model,
    files: hydratedFiles,
  };
}
