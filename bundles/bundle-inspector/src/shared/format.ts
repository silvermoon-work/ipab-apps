import { BINARY_HEX_PREVIEW_BYTES } from "./model.js";

const utf8Encoder = new TextEncoder();
const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function jsonUtf8ByteLength(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).byteLength;
}

export function formatByteSize(value: number | string | null): string {
  if (value === null) {
    return "Unknown size";
  }
  const numeric = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(numeric) || numeric < 0) {
    return typeof value === "string" ? `${value} B` : "Unknown size";
  }
  if (numeric < 1024) {
    return `${String(Math.floor(numeric))} B`;
  }
  const units = ["KiB", "MiB", "GiB", "TiB"] as const;
  let scaled = numeric / 1024;
  let unitIndex = 0;
  while (scaled >= 1024 && unitIndex < units.length - 1) {
    scaled /= 1024;
    unitIndex += 1;
  }
  return `${scaled.toFixed(scaled >= 100 ? 0 : 1)} ${units[unitIndex] ?? "TiB"}`;
}

export function formatHexDump(
  bytes: Uint8Array,
  maxBytes: number = BINARY_HEX_PREVIEW_BYTES,
): string {
  const view = bytes.subarray(0, Math.min(bytes.byteLength, maxBytes));
  if (view.byteLength === 0) {
    return "(empty)";
  }
  const lines: string[] = [];
  for (let offset = 0; offset < view.byteLength; offset += 16) {
    const slice = view.subarray(offset, Math.min(offset + 16, view.byteLength));
    const addr = offset.toString(16).padStart(8, "0");
    const hexParts: string[] = [];
    let ascii = "";
    for (let i = 0; i < 16; i += 1) {
      if (i < slice.byteLength) {
        const b = slice[i] ?? 0;
        hexParts.push(b.toString(16).padStart(2, "0"));
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
      } else {
        hexParts.push("  ");
      }
    }
    const leftHex = hexParts.slice(0, 8).join(" ");
    const rightHex = hexParts.slice(8).join(" ");
    lines.push(`${addr}  ${leftHex}  ${rightHex}  |${ascii}|`);
  }
  return lines.join("\n");
}

export interface DecodedSliceResult {
  readonly encoding: "utf-8" | "binary";
  readonly text: string | null;
  readonly consumedBytes: number;
}

function trailingIncompleteUtf8Length(bytes: Uint8Array): number {
  const len = bytes.byteLength;
  const maxCheck = Math.min(3, len);
  for (let back = 1; back <= maxCheck; back += 1) {
    const b = bytes[len - back] ?? 0;
    if ((b & 0xc0) === 0x80) {
      continue;
    }
    if ((b & 0xe0) === 0xc0) {
      return back < 2 ? back : 0;
    }
    if ((b & 0xf0) === 0xe0) {
      return back < 3 ? back : 0;
    }
    if ((b & 0xf8) === 0xf0) {
      return back < 4 ? back : 0;
    }
    return 0;
  }
  return 0;
}

/**
 * Strictly decode a byte slice as UTF-8.
 * - Any NUL byte (0x00) classifies the slice as binary.
 * - When `hasMoreBytes` is true, an incomplete trailing multi-byte UTF-8 sequence
 *   (1..3 bytes) is excluded from `consumedBytes` so callers can advance cleanly
 *   on UTF-8 codepoint boundaries without falsely marking valid UTF-8 as binary.
 */
export function decodeStrictUtf8Slice(
  bytes: Uint8Array,
  hasMoreBytes: boolean,
): DecodedSliceResult {
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0x00) {
      return {
        encoding: "binary",
        text: null,
        consumedBytes: bytes.byteLength,
      };
    }
  }

  let effectiveLen = bytes.byteLength;
  if (hasMoreBytes && effectiveLen > 0) {
    const trim = trailingIncompleteUtf8Length(bytes);
    if (trim > 0 && trim < effectiveLen) {
      effectiveLen -= trim;
    }
  }

  try {
    const text = fatalUtf8Decoder.decode(bytes.subarray(0, effectiveLen));
    return {
      encoding: "utf-8",
      text,
      consumedBytes: effectiveLen,
    };
  } catch {
    return {
      encoding: "binary",
      text: null,
      consumedBytes: bytes.byteLength,
    };
  }
}

export type PreviewKind = "binary" | "json" | "yaml" | "html" | "text";

export function detectPreviewKind(
  filePath: string,
  encoding: "utf-8" | "binary",
): PreviewKind {
  if (encoding === "binary") {
    return "binary";
  }
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".json")) {
    return "json";
  }
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) {
    return "yaml";
  }
  if (
    lower.endsWith(".html") ||
    lower.endsWith(".htm") ||
    lower.endsWith(".svg") ||
    lower.endsWith(".js") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".tsx")
  ) {
    return "html";
  }
  return "text";
}

export interface StructuredParseLimits {
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxAliases?: number;
}

export const DEFAULT_MAX_STRUCTURED_DEPTH = 32;
export const DEFAULT_MAX_STRUCTURED_NODES = 1000;
export const DEFAULT_MAX_YAML_ALIASES = 16;

export type StructuredParseResult =
  | {
      readonly ok: true;
      readonly formatted: string;
      readonly nodeCount: number;
      readonly maxDepth: number;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export function parseBoundedJson(
  text: string,
  limits?: StructuredParseLimits,
): StructuredParseResult {
  const maxDepth = limits?.maxDepth ?? DEFAULT_MAX_STRUCTURED_DEPTH;
  const maxNodes = limits?.maxNodes ?? DEFAULT_MAX_STRUCTURED_NODES;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      reason: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let nodeCount = 0;
  let observedDepth = 0;
  const stack: Array<{ readonly value: unknown; readonly depth: number }> = [
    { value: parsed, depth: 1 },
  ];

  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) {
      break;
    }
    nodeCount += 1;
    if (nodeCount > maxNodes) {
      return {
        ok: false,
        reason: `JSON exceeds maximum node limit (${String(maxNodes)}).`,
      };
    }
    if (item.depth > maxDepth) {
      return {
        ok: false,
        reason: `JSON exceeds maximum nesting depth (${String(maxDepth)}).`,
      };
    }
    if (item.depth > observedDepth) {
      observedDepth = item.depth;
    }
    if (Array.isArray(item.value)) {
      for (const child of item.value) {
        stack.push({ value: child, depth: item.depth + 1 });
      }
    } else if (item.value !== null && typeof item.value === "object") {
      for (const child of Object.values(item.value)) {
        stack.push({ value: child, depth: item.depth + 1 });
      }
    }
  }

  return {
    ok: true,
    formatted: JSON.stringify(parsed, null, 2),
    nodeCount,
    maxDepth: observedDepth,
  };
}

const YAML_ALIAS_TOKEN = /(^|[\s,:[\]{}])\*([A-Za-z0-9_-]+)/g;
const YAML_ANCHOR_TOKEN = /(^|[\s,:[\]{}])&([A-Za-z0-9_-]+)/g;

/**
 * Bounded, zero-dependency YAML preview validator & normalizer.
 * Enforces depth, node count, and alias limits; rejects unresolved or excessive
 * aliases and falls back to plain text on any violation or syntax anomaly.
 */
export function parseBoundedYaml(
  text: string,
  limits?: StructuredParseLimits,
): StructuredParseResult {
  const maxDepth = limits?.maxDepth ?? DEFAULT_MAX_STRUCTURED_DEPTH;
  const maxNodes = limits?.maxNodes ?? DEFAULT_MAX_STRUCTURED_NODES;
  const maxAliases = limits?.maxAliases ?? DEFAULT_MAX_YAML_ALIASES;

  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const indentStack: number[] = [];
  const anchors = new Set<string>();
  let nodeCount = 0;
  let aliasCount = 0;
  let observedDepth = 0;
  const formattedLines: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    const trimmed = raw.trim();
    if (
      trimmed === "" ||
      trimmed.startsWith("#") ||
      trimmed === "---" ||
      trimmed === "..."
    ) {
      formattedLines.push(raw);
      continue;
    }
    if (raw.startsWith("\t")) {
      return {
        ok: false,
        reason: `YAML line ${String(i + 1)} uses leading tabs.`,
      };
    }

    const indent = raw.length - raw.trimStart().length;
    while (
      indentStack.length > 0 &&
      (indentStack[indentStack.length - 1] ?? -1) > indent
    ) {
      indentStack.pop();
    }
    if (
      indentStack.length === 0 ||
      (indentStack[indentStack.length - 1] ?? -1) < indent
    ) {
      indentStack.push(indent);
    }

    const depth = indentStack.length;
    if (depth > maxDepth) {
      return {
        ok: false,
        reason: `YAML exceeds maximum nesting depth (${String(maxDepth)}).`,
      };
    }
    if (depth > observedDepth) {
      observedDepth = depth;
    }

    nodeCount += 1;
    if (nodeCount > maxNodes) {
      return {
        ok: false,
        reason: `YAML exceeds maximum node limit (${String(maxNodes)}).`,
      };
    }

    for (const match of trimmed.matchAll(YAML_ANCHOR_TOKEN)) {
      const name = match[2];
      if (name) {
        anchors.add(name);
      }
    }

    for (const match of trimmed.matchAll(YAML_ALIAS_TOKEN)) {
      aliasCount += 1;
      if (aliasCount > maxAliases) {
        return {
          ok: false,
          reason: `YAML exceeds maximum alias limit (${String(maxAliases)}).`,
        };
      }
      const name = match[2];
      if (name && !anchors.has(name)) {
        return {
          ok: false,
          reason: `YAML references unknown alias "*${name}" on line ${String(i + 1)}.`,
        };
      }
    }

    formattedLines.push(raw);
  }

  return {
    ok: true,
    formatted: formattedLines.join("\n"),
    nodeCount,
    maxDepth: observedDepth,
  };
}
