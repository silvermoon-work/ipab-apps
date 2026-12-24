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

export function decodeBase64Bytes(base64: string): Uint8Array {
  if (base64.length === 0) {
    return new Uint8Array(0);
  }
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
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

class YamlLimitOrSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YamlLimitOrSyntaxError";
  }
}

function isYamlWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t";
}

function isFlowIndicator(ch: string | undefined): boolean {
  return ch === "," || ch === "[" || ch === "]" || ch === "{" || ch === "}";
}

function isSequenceIndicator(content: string): boolean {
  return (
    content === "-" || content.startsWith("- ") || content.startsWith("-\t")
  );
}

function isDocumentStartMarker(raw: string): boolean {
  return raw === "---" || raw.startsWith("--- ") || raw.startsWith("---\t");
}

function isDocumentEndMarker(raw: string): boolean {
  return raw === "..." || raw.startsWith("... ") || raw.startsWith("...\t");
}

function isDocumentMarker(raw: string): boolean {
  return isDocumentStartMarker(raw) || isDocumentEndMarker(raw);
}

function isBlockScalarHeader(rest: string): boolean {
  if (rest.length === 0 || (rest[0] !== "|" && rest[0] !== ">")) {
    return false;
  }
  let idx = 1;
  let seenChomp = false;
  let seenIndent = false;
  while (idx < rest.length) {
    const ch = rest[idx];
    if ((ch === "+" || ch === "-") && !seenChomp) {
      seenChomp = true;
      idx += 1;
    } else if (ch !== undefined && ch >= "1" && ch <= "9" && !seenIndent) {
      seenIndent = true;
      idx += 1;
    } else {
      break;
    }
  }
  const trailing = rest.slice(idx).trim();
  return trailing === "" || trailing.startsWith("#");
}

function findBlockMappingColon(content: string): number {
  if (content.length === 0) {
    return -1;
  }
  const first = content[0];
  if (first === "[" || first === "{" || first === "#") {
    return -1;
  }
  if (first === '"') {
    let i = 1;
    while (i < content.length) {
      const ch = content[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        while (i < content.length && isYamlWhitespace(content[i])) {
          i += 1;
        }
        if (
          content[i] === ":" &&
          (i + 1 === content.length || isYamlWhitespace(content[i + 1]))
        ) {
          return i;
        }
        return -1;
      }
      i += 1;
    }
    return -1;
  }
  if (first === "'") {
    let i = 1;
    while (i < content.length) {
      if (content[i] === "'") {
        if (content[i + 1] === "'") {
          i += 2;
          continue;
        }
        i += 1;
        while (i < content.length && isYamlWhitespace(content[i])) {
          i += 1;
        }
        if (
          content[i] === ":" &&
          (i + 1 === content.length || isYamlWhitespace(content[i + 1]))
        ) {
          return i;
        }
        return -1;
      }
      i += 1;
    }
    return -1;
  }

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === "#" && i > 0 && isYamlWhitespace(content[i - 1])) {
      return -1;
    }
    if (
      ch === ":" &&
      (i + 1 === content.length || isYamlWhitespace(content[i + 1]))
    ) {
      return i;
    }
  }
  return -1;
}

class BoundedYamlParser {
  private readonly lines: readonly string[];
  private readonly maxDepth: number;
  private readonly maxNodes: number;
  private readonly maxAliases: number;
  private readonly anchors = new Set<string>();
  private lineIdx = 0;
  private col = 0;
  nodeCount = 0;
  observedDepth = 0;
  private aliasCount = 0;

  constructor(
    lines: readonly string[],
    maxDepth: number,
    maxNodes: number,
    maxAliases: number,
  ) {
    this.lines = lines;
    this.maxDepth = maxDepth;
    this.maxNodes = maxNodes;
    this.maxAliases = maxAliases;
  }

  private countNode(depth: number): void {
    if (depth > this.maxDepth) {
      throw new YamlLimitOrSyntaxError(
        `YAML exceeds maximum nesting depth (${String(this.maxDepth)}).`,
      );
    }
    this.nodeCount += 1;
    if (this.nodeCount > this.maxNodes) {
      throw new YamlLimitOrSyntaxError(
        `YAML exceeds maximum node limit (${String(this.maxNodes)}).`,
      );
    }
    if (depth > this.observedDepth) {
      this.observedDepth = depth;
    }
  }

  private lineAt(index: number): string {
    return this.lines[index] ?? "";
  }

  private currentLine(): string {
    return this.lineAt(this.lineIdx);
  }

  private checkNoLeadingTab(lineIndex: number): void {
    const raw = this.lineAt(lineIndex);
    if (raw.startsWith("\t")) {
      throw new YamlLimitOrSyntaxError(
        `YAML line ${String(lineIndex + 1)} uses leading tabs.`,
      );
    }
  }

  private leadingSpaces(lineIndex: number): number {
    this.checkNoLeadingTab(lineIndex);
    const raw = this.lineAt(lineIndex);
    let count = 0;
    while (count < raw.length && raw[count] === " ") {
      count += 1;
    }
    if (raw[count] === "\t") {
      throw new YamlLimitOrSyntaxError(
        `YAML line ${String(lineIndex + 1)} uses tabs in indentation.`,
      );
    }
    return count;
  }

  private skipBlankAndCommentLines(): void {
    while (this.lineIdx < this.lines.length) {
      const raw = this.currentLine();
      const trimmed = raw.trim();
      if (trimmed === "" || trimmed.startsWith("#")) {
        this.lineIdx += 1;
        continue;
      }
      this.checkNoLeadingTab(this.lineIdx);
      break;
    }
  }

  private skipFlowWsAndComments(): void {
    while (this.lineIdx < this.lines.length) {
      const line = this.currentLine();
      while (this.col < line.length && isYamlWhitespace(line[this.col])) {
        this.col += 1;
      }
      if (this.col >= line.length || line[this.col] === "#") {
        this.lineIdx += 1;
        this.col = 0;
        if (this.lineIdx < this.lines.length) {
          const nextRaw = this.currentLine();
          if (nextRaw.trim() !== "" && !nextRaw.trim().startsWith("#")) {
            this.checkNoLeadingTab(this.lineIdx);
            if (isDocumentMarker(nextRaw)) {
              throw new YamlLimitOrSyntaxError(
                `Unexpected document marker inside flow collection on line ${String(this.lineIdx + 1)}.`,
              );
            }
          }
        }
        continue;
      }
      break;
    }
  }

  private readIdentifierToken(stopOnFlow: boolean): string {
    const line = this.currentLine();
    const start = this.col;
    while (this.col < line.length) {
      const ch = line[this.col];
      if (isYamlWhitespace(ch) || ch === "#") {
        break;
      }
      if (stopOnFlow && isFlowIndicator(ch)) {
        break;
      }
      this.col += 1;
    }
    return line.slice(start, this.col);
  }

  private recordAlias(name: string, depth: number, lineNo: number): void {
    if (name === "") {
      throw new YamlLimitOrSyntaxError(
        `YAML alias missing name on line ${String(lineNo)}.`,
      );
    }
    this.aliasCount += 1;
    if (this.aliasCount > this.maxAliases) {
      throw new YamlLimitOrSyntaxError(
        `YAML exceeds maximum alias limit (${String(this.maxAliases)}).`,
      );
    }
    if (!this.anchors.has(name)) {
      throw new YamlLimitOrSyntaxError(
        `YAML references unknown alias "*${name}" on line ${String(lineNo)}.`,
      );
    }
    this.countNode(depth);
  }

  private parseDoubleQuoted(inFlow: boolean): void {
    const startLine = this.lineIdx + 1;
    this.col += 1; // consume opening "
    while (this.lineIdx < this.lines.length) {
      const line = this.currentLine();
      while (this.col < line.length) {
        const ch = line[this.col];
        if (ch === "\\") {
          if (this.col + 1 >= line.length) {
            // Escaped newline continuation
            this.col += 1;
            break;
          }
          this.col += 2;
          continue;
        }
        if (ch === '"') {
          this.col += 1;
          return;
        }
        this.col += 1;
      }
      if (!inFlow && this.lineIdx + 1 >= this.lines.length) {
        break;
      }
      this.lineIdx += 1;
      this.col = 0;
    }
    throw new YamlLimitOrSyntaxError(
      `Unterminated double-quoted string starting on line ${String(startLine)}.`,
    );
  }

  private parseSingleQuoted(inFlow: boolean): void {
    const startLine = this.lineIdx + 1;
    this.col += 1; // consume opening '
    while (this.lineIdx < this.lines.length) {
      const line = this.currentLine();
      while (this.col < line.length) {
        if (line[this.col] === "'") {
          if (line[this.col + 1] === "'") {
            this.col += 2;
            continue;
          }
          this.col += 1;
          return;
        }
        this.col += 1;
      }
      if (!inFlow && this.lineIdx + 1 >= this.lines.length) {
        break;
      }
      this.lineIdx += 1;
      this.col = 0;
    }
    throw new YamlLimitOrSyntaxError(
      `Unterminated single-quoted string starting on line ${String(startLine)}.`,
    );
  }

  private assertTrailingLineClean(): void {
    const line = this.currentLine();
    const rest = line.slice(this.col).trim();
    if (rest !== "" && !rest.startsWith("#")) {
      throw new YamlLimitOrSyntaxError(
        `Unexpected trailing content "${rest}" on line ${String(this.lineIdx + 1)}.`,
      );
    }
  }

  private parseFlowPlainScalar(stopOnColon: boolean): boolean {
    const line = this.currentLine();
    const start = this.col;
    while (this.col < line.length) {
      const ch = line[this.col];
      if (isFlowIndicator(ch)) {
        break;
      }
      if (
        ch === "#" &&
        this.col > start &&
        isYamlWhitespace(line[this.col - 1])
      ) {
        break;
      }
      if (
        stopOnColon &&
        ch === ":" &&
        (this.col + 1 === line.length ||
          isYamlWhitespace(line[this.col + 1]) ||
          isFlowIndicator(line[this.col + 1]))
      ) {
        break;
      }
      this.col += 1;
    }
    return line.slice(start, this.col).trim().length > 0;
  }

  private parseFlowNode(depth: number, stopOnColon: boolean): void {
    this.skipFlowWsAndComments();
    if (this.lineIdx >= this.lines.length) {
      throw new YamlLimitOrSyntaxError(
        "Unexpected end of YAML inside flow collection.",
      );
    }

    // Consume optional &anchor / !tag properties
    while (this.lineIdx < this.lines.length) {
      const line = this.currentLine();
      const ch = line[this.col];
      if (ch === "&") {
        this.col += 1;
        const name = this.readIdentifierToken(true);
        if (name === "") {
          throw new YamlLimitOrSyntaxError(
            `YAML anchor missing name on line ${String(this.lineIdx + 1)}.`,
          );
        }
        this.anchors.add(name);
        this.skipFlowWsAndComments();
        continue;
      }
      if (ch === "!") {
        this.readIdentifierToken(true);
        this.skipFlowWsAndComments();
        continue;
      }
      break;
    }

    if (this.lineIdx >= this.lines.length) {
      throw new YamlLimitOrSyntaxError(
        "Unexpected end of YAML after node property.",
      );
    }

    const line = this.currentLine();
    const ch = line[this.col];
    if (ch === "*") {
      this.col += 1;
      const name = this.readIdentifierToken(true);
      this.recordAlias(name, depth, this.lineIdx + 1);
      return;
    }
    if (ch === "[") {
      this.parseFlowSequence(depth);
      return;
    }
    if (ch === "{") {
      this.parseFlowMapping(depth);
      return;
    }
    if (ch === '"') {
      this.parseDoubleQuoted(true);
      this.countNode(depth);
      return;
    }
    if (ch === "'") {
      this.parseSingleQuoted(true);
      this.countNode(depth);
      return;
    }
    if (ch === "]" || ch === "}" || ch === ",") {
      throw new YamlLimitOrSyntaxError(
        `Unexpected token "${ch}" in flow collection on line ${String(this.lineIdx + 1)}.`,
      );
    }

    const hadText = this.parseFlowPlainScalar(stopOnColon);
    if (!hadText) {
      throw new YamlLimitOrSyntaxError(
        `Expected value in flow collection on line ${String(this.lineIdx + 1)}.`,
      );
    }
    this.countNode(depth);
  }

  private parseFlowSequence(depth: number): void {
    const startLine = this.lineIdx + 1;
    this.countNode(depth);
    this.col += 1; // consume '['

    for (;;) {
      this.skipFlowWsAndComments();
      if (this.lineIdx >= this.lines.length) {
        throw new YamlLimitOrSyntaxError(
          `Unclosed flow sequence "[" starting on line ${String(startLine)}.`,
        );
      }
      const line = this.currentLine();
      if (line[this.col] === "]") {
        this.col += 1;
        return;
      }

      this.parseFlowNode(depth + 1, true);
      this.skipFlowWsAndComments();
      if (this.lineIdx >= this.lines.length) {
        throw new YamlLimitOrSyntaxError(
          `Unclosed flow sequence "[" starting on line ${String(startLine)}.`,
        );
      }
      const afterElemLine = this.currentLine();
      if (
        afterElemLine[this.col] === ":" &&
        (this.col + 1 === afterElemLine.length ||
          isYamlWhitespace(afterElemLine[this.col + 1]) ||
          isFlowIndicator(afterElemLine[this.col + 1]))
      ) {
        // Compact single-pair flow mapping inside sequence, e.g. [a: 1]
        this.col += 1;
        this.skipFlowWsAndComments();
        if (this.lineIdx >= this.lines.length) {
          throw new YamlLimitOrSyntaxError(
            `Unclosed flow sequence "[" starting on line ${String(startLine)}.`,
          );
        }
        const valLine = this.currentLine();
        if (valLine[this.col] === "," || valLine[this.col] === "]") {
          this.countNode(depth + 2);
        } else {
          this.parseFlowNode(depth + 2, false);
        }
        this.skipFlowWsAndComments();
      }

      if (this.lineIdx >= this.lines.length) {
        throw new YamlLimitOrSyntaxError(
          `Unclosed flow sequence "[" starting on line ${String(startLine)}.`,
        );
      }
      const sepLine = this.currentLine();
      const sep = sepLine[this.col];
      if (sep === ",") {
        this.col += 1;
        continue;
      }
      if (sep === "]") {
        this.col += 1;
        return;
      }
      throw new YamlLimitOrSyntaxError(
        `Expected "," or "]" in flow sequence on line ${String(this.lineIdx + 1)}.`,
      );
    }
  }

  private parseFlowMapping(depth: number): void {
    const startLine = this.lineIdx + 1;
    this.countNode(depth);
    this.col += 1; // consume '{'

    for (;;) {
      this.skipFlowWsAndComments();
      if (this.lineIdx >= this.lines.length) {
        throw new YamlLimitOrSyntaxError(
          `Unclosed flow mapping "{" starting on line ${String(startLine)}.`,
        );
      }
      const line = this.currentLine();
      if (line[this.col] === "}") {
        this.col += 1;
        return;
      }

      const keyChar = line[this.col];
      if (keyChar === ":") {
        throw new YamlLimitOrSyntaxError(
          `Missing key before ":" in flow mapping on line ${String(this.lineIdx + 1)}.`,
        );
      }
      if (keyChar === '"') {
        this.parseDoubleQuoted(true);
      } else if (keyChar === "'") {
        this.parseSingleQuoted(true);
      } else if (
        keyChar === "," ||
        keyChar === "]" ||
        keyChar === "[" ||
        keyChar === "{"
      ) {
        throw new YamlLimitOrSyntaxError(
          `Invalid key token "${keyChar}" in flow mapping on line ${String(this.lineIdx + 1)}.`,
        );
      } else {
        const hadKey = this.parseFlowPlainScalar(true);
        if (!hadKey) {
          throw new YamlLimitOrSyntaxError(
            `Expected key in flow mapping on line ${String(this.lineIdx + 1)}.`,
          );
        }
      }

      this.skipFlowWsAndComments();
      if (this.lineIdx >= this.lines.length) {
        throw new YamlLimitOrSyntaxError(
          `Unclosed flow mapping "{" starting on line ${String(startLine)}.`,
        );
      }
      const colonLine = this.currentLine();
      if (colonLine[this.col] !== ":") {
        throw new YamlLimitOrSyntaxError(
          `Expected ":" after key in flow mapping on line ${String(this.lineIdx + 1)}.`,
        );
      }
      this.col += 1;
      this.skipFlowWsAndComments();
      if (this.lineIdx >= this.lines.length) {
        throw new YamlLimitOrSyntaxError(
          `Unclosed flow mapping "{" starting on line ${String(startLine)}.`,
        );
      }
      const valLine = this.currentLine();
      if (valLine[this.col] === "," || valLine[this.col] === "}") {
        this.countNode(depth + 1);
      } else {
        this.parseFlowNode(depth + 1, false);
      }

      this.skipFlowWsAndComments();
      if (this.lineIdx >= this.lines.length) {
        throw new YamlLimitOrSyntaxError(
          `Unclosed flow mapping "{" starting on line ${String(startLine)}.`,
        );
      }
      const sepLine = this.currentLine();
      const sep = sepLine[this.col];
      if (sep === ",") {
        this.col += 1;
        continue;
      }
      if (sep === "}") {
        this.col += 1;
        return;
      }
      throw new YamlLimitOrSyntaxError(
        `Expected "," or "}" in flow mapping on line ${String(this.lineIdx + 1)}.`,
      );
    }
  }

  private consumeBlockScalarBody(parentIndent: number): void {
    this.lineIdx += 1;
    while (this.lineIdx < this.lines.length) {
      const raw = this.currentLine();
      if (raw.trim() === "") {
        this.lineIdx += 1;
        continue;
      }
      if (isDocumentMarker(raw)) {
        break;
      }
      const indent = this.leadingSpaces(this.lineIdx);
      if (indent <= parentIndent) {
        break;
      }
      this.lineIdx += 1;
    }
  }

  private parseInlineValue(
    startCol: number,
    parentIndent: number,
    depth: number,
  ): void {
    this.col = startCol;
    const line = this.currentLine();
    while (this.col < line.length && isYamlWhitespace(line[this.col])) {
      this.col += 1;
    }

    // Consume optional &anchor / !tag properties on this line
    while (this.col < line.length) {
      const ch = line[this.col];
      if (ch === "&") {
        this.col += 1;
        const name = this.readIdentifierToken(false);
        if (name === "") {
          throw new YamlLimitOrSyntaxError(
            `YAML anchor missing name on line ${String(this.lineIdx + 1)}.`,
          );
        }
        this.anchors.add(name);
        while (this.col < line.length && isYamlWhitespace(line[this.col])) {
          this.col += 1;
        }
        continue;
      }
      if (ch === "!") {
        this.readIdentifierToken(false);
        while (this.col < line.length && isYamlWhitespace(line[this.col])) {
          this.col += 1;
        }
        continue;
      }
      break;
    }

    const rest = line.slice(this.col);
    if (rest.trim() === "" || rest.trimStart().startsWith("#")) {
      this.lineIdx += 1;
      this.col = 0;
      this.skipBlankAndCommentLines();
      if (
        this.lineIdx < this.lines.length &&
        !isDocumentMarker(this.currentLine())
      ) {
        const nextIndent = this.leadingSpaces(this.lineIdx);
        const nextContent = this.currentLine().slice(nextIndent);
        if (
          nextIndent > parentIndent ||
          (nextIndent === parentIndent && isSequenceIndicator(nextContent))
        ) {
          this.parseBlockNode(nextIndent, depth);
          return;
        }
      }
      this.countNode(depth);
      return;
    }

    const first = rest[0];
    if (first === "[") {
      this.parseFlowSequence(depth);
      this.assertTrailingLineClean();
      this.lineIdx += 1;
      this.col = 0;
      return;
    }
    if (first === "{") {
      this.parseFlowMapping(depth);
      this.assertTrailingLineClean();
      this.lineIdx += 1;
      this.col = 0;
      return;
    }
    if (first === "]" || first === "}" || first === ",") {
      throw new YamlLimitOrSyntaxError(
        `Unexpected token "${first}" on line ${String(this.lineIdx + 1)}.`,
      );
    }
    if (first === "*") {
      this.col += 1;
      const name = this.readIdentifierToken(false);
      this.recordAlias(name, depth, this.lineIdx + 1);
      this.assertTrailingLineClean();
      this.lineIdx += 1;
      this.col = 0;
      return;
    }
    if (isBlockScalarHeader(rest)) {
      this.countNode(depth);
      this.consumeBlockScalarBody(parentIndent);
      this.col = 0;
      return;
    }
    if (first === '"') {
      this.parseDoubleQuoted(false);
      this.assertTrailingLineClean();
      this.countNode(depth);
      this.lineIdx += 1;
      this.col = 0;
      return;
    }
    if (first === "'") {
      this.parseSingleQuoted(false);
      this.assertTrailingLineClean();
      this.countNode(depth);
      this.lineIdx += 1;
      this.col = 0;
      return;
    }

    this.countNode(depth);
    this.lineIdx += 1;
    this.col = 0;
  }

  private parseBlockMapping(
    mapIndent: number,
    depth: number,
    firstLineCol?: number,
  ): void {
    this.countNode(depth);
    let isFirst = true;

    while (this.lineIdx < this.lines.length) {
      let curCol: number;
      if (isFirst && firstLineCol !== undefined) {
        curCol = firstLineCol;
        isFirst = false;
      } else {
        isFirst = false;
        this.skipBlankAndCommentLines();
        if (
          this.lineIdx >= this.lines.length ||
          isDocumentMarker(this.currentLine())
        ) {
          break;
        }
        const curIndent = this.leadingSpaces(this.lineIdx);
        if (curIndent < mapIndent) {
          break;
        }
        if (curIndent > mapIndent) {
          throw new YamlLimitOrSyntaxError(
            `Unexpected indentation on line ${String(this.lineIdx + 1)}.`,
          );
        }
        curCol = curIndent;
      }

      const raw = this.currentLine();
      const content = raw.slice(curCol);
      const colonOffset = findBlockMappingColon(content);
      if (colonOffset < 0) {
        throw new YamlLimitOrSyntaxError(
          `Expected mapping key with ":" on line ${String(this.lineIdx + 1)}.`,
        );
      }
      const keyPart = content.slice(0, colonOffset).trim();
      if (keyPart === "") {
        throw new YamlLimitOrSyntaxError(
          `Missing mapping key before ":" on line ${String(this.lineIdx + 1)}.`,
        );
      }

      this.parseInlineValue(curCol + colonOffset + 1, mapIndent, depth + 1);
    }
  }

  private parseBlockSequence(
    seqIndent: number,
    depth: number,
    firstLineCol?: number,
  ): void {
    this.countNode(depth);
    let isFirst = true;

    while (this.lineIdx < this.lines.length) {
      let curCol: number;
      if (isFirst && firstLineCol !== undefined) {
        curCol = firstLineCol;
        isFirst = false;
      } else {
        isFirst = false;
        this.skipBlankAndCommentLines();
        if (
          this.lineIdx >= this.lines.length ||
          isDocumentMarker(this.currentLine())
        ) {
          break;
        }
        const curIndent = this.leadingSpaces(this.lineIdx);
        if (curIndent < seqIndent) {
          break;
        }
        if (curIndent > seqIndent) {
          throw new YamlLimitOrSyntaxError(
            `Unexpected indentation on line ${String(this.lineIdx + 1)}.`,
          );
        }
        curCol = curIndent;
      }

      const raw = this.currentLine();
      const content = raw.slice(curCol);
      if (!isSequenceIndicator(content)) {
        break;
      }

      let itemCol = curCol + 1;
      while (itemCol < raw.length && isYamlWhitespace(raw[itemCol])) {
        itemCol += 1;
      }
      const rest = raw.slice(itemCol);
      if (rest.trim() === "" || rest.trimStart().startsWith("#")) {
        this.lineIdx += 1;
        this.col = 0;
        this.skipBlankAndCommentLines();
        if (
          this.lineIdx < this.lines.length &&
          !isDocumentMarker(this.currentLine())
        ) {
          const nextIndent = this.leadingSpaces(this.lineIdx);
          if (nextIndent > seqIndent) {
            this.parseBlockNode(nextIndent, depth + 1);
            continue;
          }
        }
        this.countNode(depth + 1);
      } else if (isSequenceIndicator(rest)) {
        this.parseBlockSequence(itemCol, depth + 1, itemCol);
      } else if (findBlockMappingColon(rest) >= 0) {
        this.parseBlockMapping(itemCol, depth + 1, itemCol);
      } else {
        this.parseInlineValue(itemCol, seqIndent, depth + 1);
      }
    }
  }

  private parseBlockNode(indent: number, depth: number): void {
    const raw = this.currentLine();
    const content = raw.slice(indent);
    if (isSequenceIndicator(content)) {
      this.parseBlockSequence(indent, depth);
      return;
    }
    if (findBlockMappingColon(content) >= 0) {
      this.parseBlockMapping(indent, depth);
      return;
    }
    this.parseInlineValue(indent, indent - 1, depth);
  }

  parseDocumentStream(): void {
    while (this.lineIdx < this.lines.length) {
      this.skipBlankAndCommentLines();
      if (this.lineIdx >= this.lines.length) {
        break;
      }
      const raw = this.currentLine();
      if (raw.startsWith("%")) {
        this.lineIdx += 1;
        continue;
      }
      if (isDocumentEndMarker(raw)) {
        const rest = raw.slice(3).trim();
        if (rest !== "" && !rest.startsWith("#")) {
          throw new YamlLimitOrSyntaxError(
            `Unexpected trailing content "${rest}" after document end marker on line ${String(this.lineIdx + 1)}.`,
          );
        }
        this.lineIdx += 1;
        continue;
      }
      if (isDocumentStartMarker(raw)) {
        let startCol = 3;
        while (startCol < raw.length && isYamlWhitespace(raw[startCol])) {
          startCol += 1;
        }
        const rest = raw.slice(startCol);
        if (rest === "" || rest.startsWith("#")) {
          this.lineIdx += 1;
          continue;
        }
        this.parseInlineValue(startCol, -1, 1);
      } else {
        const indent = this.leadingSpaces(this.lineIdx);
        this.parseBlockNode(indent, 1);
      }
      this.skipBlankAndCommentLines();
      if (
        this.lineIdx < this.lines.length &&
        !isDocumentMarker(this.currentLine())
      ) {
        throw new YamlLimitOrSyntaxError(
          `Unexpected YAML content on line ${String(this.lineIdx + 1)}.`,
        );
      }
    }
  }
}

/**
 * Bounded, zero-dependency YAML preview validator & normalizer.
 * Parses block and flow YAML structures, enforcing actual depth, node count,
 * and alias limits; rejects malformed syntax and unresolved or excessive
 * aliases so callers can fall back to plain text.
 */
export function parseBoundedYaml(
  text: string,
  limits?: StructuredParseLimits,
): StructuredParseResult {
  const maxDepth = limits?.maxDepth ?? DEFAULT_MAX_STRUCTURED_DEPTH;
  const maxNodes = limits?.maxNodes ?? DEFAULT_MAX_STRUCTURED_NODES;
  const maxAliases = limits?.maxAliases ?? DEFAULT_MAX_YAML_ALIASES;

  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const parser = new BoundedYamlParser(lines, maxDepth, maxNodes, maxAliases);

  try {
    parser.parseDocumentStream();
  } catch (err) {
    return {
      ok: false,
      reason:
        err instanceof YamlLimitOrSyntaxError
          ? err.message
          : `Invalid YAML: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return {
    ok: true,
    formatted: normalized,
    nodeCount: parser.nodeCount,
    maxDepth: parser.observedDepth,
  };
}
