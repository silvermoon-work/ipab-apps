import { z } from "zod";

export const INSPECTOR_VIEW_URI =
  "ui://ipab-bundle-inspector/inspector" as const;
export const INSPECTOR_ASSET_DIR = "resources/mcp" as const;
export const MCP_INSPECTOR_ASSET_PATH = "resources/mcp/inspector.html" as const;

export const MAX_LIST_LIMIT = 100;
export const DEFAULT_LIST_LIMIT = 100;
export const MAX_SLICE_BYTES = 16 * 1024;
export const DEFAULT_SLICE_BYTES = 16 * 1024;
export const DEFAULT_PREVIEW_CUMULATIVE_BYTES = 256 * 1024;
export const BINARY_HEX_PREVIEW_BYTES = 256;
export const MAX_UNRANGED_STREAM_BYTES = 256 * 1024;
export const MAX_CORRUPT_MANIFEST_PREVIEW_BYTES = 4 * 1024;

/**
 * Maximum UTF-8 byte length of a single MCP JSON-RPC message (64 KiB).
 * We enforce both this hard limit on the JSON-RPC envelope and a safe payload budget.
 */
export const MAX_JSON_RPC_MESSAGE_BYTES = 65_536;
export const MAX_MCP_PAYLOAD_BYTES = 60 * 1024;

export type InspectorErrorCode =
  | "INVALID_ARGUMENT"
  | "PATH_OUT_OF_BOUNDS"
  | "NOT_FOUND"
  | "UNSUPPORTED_KIND"
  | "LIMIT_EXCEEDED"
  | "KERNEL_UNAVAILABLE"
  | "ABORTED"
  | "INTERNAL_ERROR";

export class InspectorToolError extends Error {
  readonly code: InspectorErrorCode;
  readonly details?: Record<string, unknown> | undefined;

  constructor(
    code: InspectorErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "InspectorToolError";
    this.code = code;
    this.details = details;
  }
}

export type RootKind = "bundle" | "directory" | "file" | "block";

export interface ManifestDiagnostic {
  readonly status: "valid" | "missing" | "corrupt";
  readonly message: string | null;
  readonly rawPreview?: string | null | undefined;
}

export interface InspectRootResponse {
  readonly rootCid: string;
  readonly kind: RootKind;
  readonly targetName?: string;
  readonly readOnly: true;
  readonly size: string | null;
  readonly entries: string | null;
  readonly title: string | null;
  readonly description: string | null;
  readonly entry: string | null;
  readonly type: string | null;
  readonly typeCid: string | null;
  readonly manifestCid: string | null;
  readonly preview: string | null;
  readonly manifestDiagnostic: ManifestDiagnostic;
}

export interface ChildEntryDto {
  readonly name: string;
  readonly path: string;
  readonly cid: string;
  readonly kind: RootKind;
}

export interface ListChildrenResponse {
  readonly rootCid: string;
  readonly path: string;
  readonly cid: string;
  readonly entries: readonly ChildEntryDto[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface ReadSliceResponse {
  readonly rootCid: string;
  readonly path: string;
  readonly cid: string;
  readonly kind: "file" | "block";
  readonly offset: number;
  readonly requestedLength: number;
  readonly actualLength: number;
  readonly totalLength: number | null;
  readonly encoding: "utf-8" | "binary";
  readonly text: string | null;
  readonly dataBase64: string;
  readonly hexPreview: string | null;
  readonly truncated: boolean;
  readonly nextOffset: number | null;
}

export interface UiAssetChunkResponse {
  readonly part: number;
  readonly count: number;
  readonly totalBytes: number;
  readonly dataBase64: string;
}

export const emptyInputSchema = z.object({}).strict();

export const listChildrenInputSchema = z
  .object({
    path: z.string().max(4096).optional().default(""),
    cursor: z.string().min(1).max(2048).nullable().optional().default(null),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_LIST_LIMIT)
      .optional()
      .default(DEFAULT_LIST_LIMIT),
  })
  .strict();

export type ListChildrenInput = z.infer<typeof listChildrenInputSchema>;

export const readSliceInputSchema = z
  .object({
    path: z.string().max(4096).optional().default(""),
    offset: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .optional()
      .default(0),
    length: z
      .number()
      .int()
      .min(1)
      .max(MAX_SLICE_BYTES)
      .optional()
      .default(DEFAULT_SLICE_BYTES),
  })
  .strict();

export type ReadSliceInput = z.infer<typeof readSliceInputSchema>;

export const uiAssetChunkInputSchema = z
  .object({
    part: z.number().int().min(0),
  })
  .strict();

export interface InspectorClientPort {
  inspectRoot(): Promise<InspectRootResponse>;
  listChildren(request: {
    readonly path?: string;
    readonly cursor?: string | null;
    readonly limit?: number;
  }): Promise<ListChildrenResponse>;
  readSlice(request: {
    readonly path?: string;
    readonly offset?: number;
    readonly length?: number;
  }): Promise<ReadSliceResponse>;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}
const URI_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Strictly confine a user-provided path inside the pinned root.
 * - "" or "." resolves to "" (root)
 * - Rejects leading slashes (absolute paths), backslashes, traversal (".." / "."),
 *   empty segments ("//"), control chars / NUL, URI schemes, and Windows drive prefixes.
 */
export function normalizeRelativePath(rawPath: string): string {
  if (rawPath === "" || rawPath === ".") {
    return "";
  }
  if (hasControlChar(rawPath)) {
    throw new InspectorToolError(
      "PATH_OUT_OF_BOUNDS",
      "Path contains forbidden control characters.",
    );
  }
  if (rawPath.startsWith("/") || rawPath.startsWith("\\")) {
    throw new InspectorToolError(
      "PATH_OUT_OF_BOUNDS",
      `Absolute paths are not allowed: "${rawPath}". Use a path relative to the pinned root.`,
    );
  }
  if (rawPath.includes("\\")) {
    throw new InspectorToolError(
      "PATH_OUT_OF_BOUNDS",
      `Backslashes are not allowed in content paths: "${rawPath}".`,
    );
  }
  if (URI_SCHEME_PATTERN.test(rawPath)) {
    throw new InspectorToolError(
      "PATH_OUT_OF_BOUNDS",
      `URI schemes or drive prefixes are not allowed in relative paths: "${rawPath}".`,
    );
  }

  const trimmed = rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
  if (trimmed === "") {
    throw new InspectorToolError(
      "PATH_OUT_OF_BOUNDS",
      `Absolute paths are not allowed: "${rawPath}".`,
    );
  }

  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new InspectorToolError(
        "PATH_OUT_OF_BOUNDS",
        `Path traversal or empty segment is not allowed: "${rawPath}".`,
      );
    }
  }
  return segments.join("/");
}

export function toKernelPath(normalizedRelativePath: string): string {
  return normalizedRelativePath === "" ? "/" : `/${normalizedRelativePath}`;
}

export function joinRelativePath(parent: string, name: string): string {
  const joined = parent === "" ? name : `${parent}/${name}`;
  return normalizeRelativePath(joined);
}
