import type {
  Availability,
  Cid,
  Cursor,
  Decision,
  Entry,
  Id,
  Inspection,
  KernelInfo,
  KeyId,
  Member,
  Node,
  Presence,
  Process,
  Roster,
  SignedJws,
  Snapshot,
  U64,
  Verdict,
} from "@ipab/kernel-client";
import { z } from "zod";

export const CONSOLE_VIEW_URI =
  "ui://ipab-system-console/console.html" as const;
export const MCP_CONSOLE_ASSET_PATH = "resources/mcp/console.html" as const;
export const CONSOLE_ASSET_DIR = "resources/mcp" as const;

export const MAX_CONTENT_LIST_LIMIT = 50;
export const DEFAULT_CONTENT_LIST_LIMIT = 25;
export const MAX_CONTENT_PROBE_CIDS = 64;
export const DEFAULT_PREVIEW_MAX_BYTES = 16_384;
export const MAX_PREVIEW_BYTES = 24_576;
export const DEFAULT_LOG_READ_LIMIT = 8_192;
export const MAX_LOG_READ_LIMIT = 16_384;
export const DEFAULT_TRUST_LIST_LIMIT = 20;
export const MAX_TRUST_LIST_LIMIT = 25;

export type ConsoleTabId = "kernel" | "content" | "sessions" | "trust";

export type ConsoleErrorCode =
  | "KERNEL_UNAVAILABLE"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "LIMIT_EXCEEDED"
  | "CANCELLED"
  | "INVALID_ARGUMENT"
  | "STALE_TARGET"
  | "INTERNAL_ERROR";

export class ConsoleToolError extends Error {
  readonly code: ConsoleErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: ConsoleErrorCode,
    message: string,
    options?: {
      readonly details?: Readonly<Record<string, unknown>>;
      readonly cause?: unknown;
    },
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "ConsoleToolError";
    this.code = code;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

const u64StringSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/, "Expected unsigned 64-bit decimal string");

const nonEmptyIdSchema = z.string().trim().min(1).max(256);

export const emptyInputSchema = z.object({}).strict();

export const uiAssetChunkInputSchema = z
  .object({
    part: z.number().int().min(0),
  })
  .strict();

export const contentBrowseInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list"),
      root: nonEmptyIdSchema.nullable().optional(),
      path: z.string().max(4096).optional(),
      after: z.string().max(512).nullable().optional(),
      limit: z.number().int().min(1).max(MAX_CONTENT_LIST_LIMIT).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("inspect"),
      root: nonEmptyIdSchema.nullable().optional(),
      path: z.string().max(4096),
    })
    .strict(),
  z
    .object({
      action: z.literal("probe"),
      cids: z.array(nonEmptyIdSchema).min(1).max(MAX_CONTENT_PROBE_CIDS),
    })
    .strict(),
  z
    .object({
      action: z.literal("preview"),
      root: nonEmptyIdSchema.nullable().optional(),
      path: z.string().max(4096),
      maxBytes: z.number().int().min(1).max(MAX_PREVIEW_BYTES).optional(),
    })
    .strict(),
]);

export type ContentBrowseRequest = z.infer<typeof contentBrowseInputSchema>;

export const sessionQueryInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list"),
    })
    .strict(),
  z
    .object({
      action: z.literal("inspect"),
      sessionId: nonEmptyIdSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("read_logs"),
      sessionId: nonEmptyIdSchema,
      offset: u64StringSchema.nullable().optional(),
      limit: z.number().int().min(1).max(MAX_LOG_READ_LIMIT).optional(),
    })
    .strict(),
]);

export type SessionQueryRequest = z.infer<typeof sessionQueryInputSchema>;

export const sessionStopInputSchema = z
  .object({
    sessionId: nonEmptyIdSchema,
    confirmSessionId: nonEmptyIdSchema,
  })
  .strict();

export type SessionStopRequest = z.infer<typeof sessionStopInputSchema>;

export const sessionKillInputSchema = z
  .object({
    sessionId: nonEmptyIdSchema,
    confirmSessionId: nonEmptyIdSchema,
    confirmKill: z.literal(true),
  })
  .strict();

export type SessionKillRequest = z.infer<typeof sessionKillInputSchema>;

export const trustOverviewInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("inspect"),
    })
    .strict(),
  z
    .object({
      action: z.literal("list_decisions"),
      appCid: nonEmptyIdSchema,
      deviceId: nonEmptyIdSchema.nullable().optional(),
      after: nonEmptyIdSchema.nullable().optional(),
      limit: z.number().int().min(1).max(MAX_TRUST_LIST_LIMIT).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("evaluate"),
      appCid: nonEmptyIdSchema,
      deviceId: nonEmptyIdSchema,
    })
    .strict(),
]);

export type TrustOverviewRequest = z.infer<typeof trustOverviewInputSchema>;

export interface ConsoleEventsState {
  readonly version: number;
  readonly connected: boolean;
  readonly stale: boolean;
  readonly contentVersion: number;
  readonly sessionsVersion: number;
  readonly trustVersion: number;
  readonly lastCursor: Cursor | null;
  readonly lastError: string | null;
}

export interface KernelOverviewResponse {
  readonly reachable: true;
  readonly info: KernelInfo;
  readonly appCid: Cid | null;
  readonly events: ConsoleEventsState;
}

export interface ContentListResponse {
  readonly action: "list";
  readonly root: Cid;
  readonly path: string;
  readonly cid: Cid;
  readonly entries: readonly Entry[];
  readonly next: string | null;
}

export interface ContentInspectResponse {
  readonly action: "inspect";
  readonly root: Cid;
  readonly path: string;
  readonly cid: Cid;
  readonly node: Node;
}

export interface ContentProbeResponse {
  readonly action: "probe";
  readonly items: readonly { readonly cid: Cid; readonly state: Presence }[];
  readonly protectedUntil: string;
}

export type ContentPreviewBody =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly bytesRead: number;
      readonly totalSize: number | null;
      readonly truncated: boolean;
    }
  | {
      readonly kind: "binary";
      readonly hexPreview: string;
      readonly bytesRead: number;
      readonly totalSize: number | null;
      readonly truncated: boolean;
    };

export interface ContentPreviewResponse {
  readonly action: "preview";
  readonly root: Cid;
  readonly path: string;
  readonly nodeCid: Cid;
  readonly preview: ContentPreviewBody;
}

export type ContentBrowseResponse =
  | ContentListResponse
  | ContentInspectResponse
  | ContentProbeResponse
  | ContentPreviewResponse;

export interface SessionListResult {
  readonly action: "list";
  readonly processes: readonly Process[];
  readonly cursor: Cursor;
}

export interface SessionInspectResult {
  readonly action: "inspect";
  readonly process: Process;
  readonly cursor: Cursor;
}

export interface SessionReadLogsResult {
  readonly action: "read_logs";
  readonly sessionId: Id;
  readonly first: U64;
  readonly next: U64;
  readonly end: U64;
  readonly cursor: Cursor;
  readonly text: string;
  readonly byteLength: number;
  readonly gapDetected: boolean;
  readonly hasMore: boolean;
}

export type SessionQueryResponse =
  SessionListResult | SessionInspectResult | SessionReadLogsResult;

export interface SessionActionResponse {
  readonly action: "stop" | "kill";
  readonly snapshot: Snapshot;
}

export interface DecodedRosterMember {
  readonly deviceId: Id;
  readonly key: Member["key"];
  readonly isLocalDevice: boolean;
}

export type RosterDecodeState =
  | {
      readonly status: "not_installed";
      readonly members: readonly [];
    }
  | {
      readonly status: "parsed";
      readonly kid: KeyId;
      readonly roster: Roster;
      readonly members: readonly DecodedRosterMember[];
    }
  | {
      readonly status: "parse_error";
      readonly error: string;
      readonly members: readonly [];
    };

export interface TrustInspectResponse {
  readonly action: "inspect";
  readonly localDeviceId: Id;
  readonly authority: {
    readonly root: KeyId;
    readonly generation: U64;
    readonly epoch: U64;
    readonly hasRoster: boolean;
  };
  readonly roster: RosterDecodeState;
}

export type DecodedDecisionRecord =
  | {
      readonly status: "parsed";
      readonly kid: KeyId;
      readonly decision: Decision;
    }
  | {
      readonly status: "parse_error";
      readonly error: string;
    };

export interface TrustListDecisionsResponse {
  readonly action: "list_decisions";
  readonly appCid: Cid;
  readonly deviceId: Id | null;
  readonly epoch: U64;
  readonly revision: U64;
  readonly next: KeyId | null;
  readonly decisions: readonly DecodedDecisionRecord[];
}

export interface TrustEvaluateResponse {
  readonly action: "evaluate";
  readonly appCid: Cid;
  readonly deviceId: Id;
  readonly verdict: Verdict;
}

export type TrustOverviewResponse =
  TrustInspectResponse | TrustListDecisionsResponse | TrustEvaluateResponse;

export interface UiAssetChunkResponse {
  readonly part: number;
  readonly count: number;
  readonly totalBytes: number;
  readonly dataBase64: string;
}

export interface ConsoleClientPort {
  kernelOverview(): Promise<KernelOverviewResponse>;
  events(): Promise<ConsoleEventsState>;
  contentBrowse(request: ContentBrowseRequest): Promise<ContentBrowseResponse>;
  sessionQuery(request: SessionQueryRequest): Promise<SessionQueryResponse>;
  sessionStop(request: SessionStopRequest): Promise<SessionActionResponse>;
  sessionKill(request: SessionKillRequest): Promise<SessionActionResponse>;
  trustOverview(request: TrustOverviewRequest): Promise<TrustOverviewResponse>;
}

// eslint-disable-next-line no-control-regex -- Intentional control-character check.
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/**
 * Normalize a content path to a safe absolute kernel path ("/" or "/a/b").
 * Rejects backslashes, control characters, traversal segments, and percent-encoded traversal.
 */
export function normalizeContentPath(rawPath: string | undefined): string {
  const input = rawPath ?? "/";
  if (CONTROL_CHAR_RE.test(input)) {
    throw new ConsoleToolError(
      "INVALID_ARGUMENT",
      "Content path must not contain control characters.",
    );
  }
  if (input.includes("\\")) {
    throw new ConsoleToolError(
      "INVALID_ARGUMENT",
      "Content path must use forward slashes.",
    );
  }
  if (/%2e|%2f|%5c|%00/i.test(input)) {
    throw new ConsoleToolError(
      "INVALID_ARGUMENT",
      "Content path must not contain percent-encoded traversal or separator characters.",
    );
  }
  const trimmed = input.trim();
  if (trimmed === "" || trimmed === "/") {
    return "/";
  }
  const withoutLeading = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
  const withoutTrailing = withoutLeading.endsWith("/")
    ? withoutLeading.slice(0, -1)
    : withoutLeading;
  if (withoutTrailing.length === 0) {
    return "/";
  }
  const segments = withoutTrailing.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new ConsoleToolError(
        "INVALID_ARGUMENT",
        `Invalid content path segment in "${input}".`,
      );
    }
  }
  return `/${segments.join("/")}`;
}

export function joinContentPath(parentPath: string, entryName: string): string {
  const normalizedParent = normalizeContentPath(parentPath);
  if (
    entryName.length === 0 ||
    entryName === "." ||
    entryName === ".." ||
    entryName.includes("/") ||
    entryName.includes("\\") ||
    CONTROL_CHAR_RE.test(entryName)
  ) {
    throw new ConsoleToolError(
      "INVALID_ARGUMENT",
      `Invalid content entry name "${entryName}".`,
    );
  }
  return normalizedParent === "/"
    ? `/${entryName}`
    : `${normalizedParent}/${entryName}`;
}

function decodeBase64UrlToUtf8(input: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new Error("Invalid base64url segment.");
  }
  const padded = input
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = globalThis.atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

const jwsHeaderSchema = z
  .object({
    alg: z.literal("EdDSA"),
    kid: z.string().min(1),
    typ: z.enum(["ipab-roster-v1+jws", "ipab-decision-v1+jws"]),
  })
  .strict();

const publicJwkSchema = z
  .object({
    kty: z.literal("OKP"),
    crv: z.literal("Ed25519"),
    x: z.string().min(1),
  })
  .strict();

const rosterPayloadSchema = z
  .object({
    root: z.string().min(1),
    generation: u64StringSchema,
    epoch: u64StringSchema,
    members: z.array(
      z
        .object({
          deviceId: z.string().min(1),
          key: publicJwkSchema,
        })
        .strict(),
    ),
  })
  .strict();

const decisionPayloadSchema = z.discriminatedUnion("action", [
  z
    .object({
      root: z.string().min(1),
      epoch: u64StringSchema,
      appCid: z.string().min(1),
      deviceId: z.string().min(1).nullable(),
      action: z.literal("revoke"),
      counter: u64StringSchema,
    })
    .strict(),
  z
    .object({
      root: z.string().min(1),
      epoch: u64StringSchema,
      appCid: z.string().min(1),
      deviceId: z.string().min(1).nullable(),
      action: z.literal("approve"),
      counter: u64StringSchema,
      barrier: z.string().min(1),
    })
    .strict(),
]);

function splitCompactJws(jws: SignedJws): {
  readonly header: z.infer<typeof jwsHeaderSchema>;
  readonly payload: unknown;
} {
  const parts = jws.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error("Expected 3-segment compact JWS.");
  }
  const headerJson: unknown = JSON.parse(decodeBase64UrlToUtf8(parts[0]));
  const header = jwsHeaderSchema.parse(headerJson);
  const payload: unknown = JSON.parse(decodeBase64UrlToUtf8(parts[1]));
  return { header, payload };
}

export function decodeRosterJws(
  jws: SignedJws | null,
  localDeviceId: Id,
): RosterDecodeState {
  if (jws === null) {
    return { status: "not_installed", members: [] };
  }
  try {
    const { header, payload } = splitCompactJws(jws);
    if (header.typ !== "ipab-roster-v1+jws") {
      return {
        status: "parse_error",
        error: `Unexpected roster JWS typ "${header.typ}".`,
        members: [],
      };
    }
    const roster = rosterPayloadSchema.parse(payload);
    return {
      status: "parsed",
      kid: header.kid,
      roster,
      members: roster.members.map((member) => ({
        deviceId: member.deviceId,
        key: member.key,
        isLocalDevice: member.deviceId === localDeviceId,
      })),
    };
  } catch (cause) {
    return {
      status: "parse_error",
      error: cause instanceof Error ? cause.message : String(cause),
      members: [],
    };
  }
}

export function decodeDecisionJws(jws: SignedJws): DecodedDecisionRecord {
  try {
    const { header, payload } = splitCompactJws(jws);
    if (header.typ !== "ipab-decision-v1+jws") {
      return {
        status: "parse_error",
        error: `Unexpected decision JWS typ "${header.typ}".`,
      };
    }
    const decision = decisionPayloadSchema.parse(payload);
    return {
      status: "parsed",
      kid: header.kid,
      decision,
    };
  } catch (cause) {
    return {
      status: "parse_error",
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

export function buildAvailabilityItems(
  cids: readonly Cid[],
  availability: Availability,
): ContentProbeResponse {
  if (availability.states.length !== cids.length) {
    throw new ConsoleToolError(
      "INTERNAL_ERROR",
      `Kernel probe returned ${String(availability.states.length)} states for ${String(cids.length)} CIDs.`,
    );
  }
  return {
    action: "probe",
    items: cids.map((cid, index) => ({
      cid,
      state: availability.states[index]!,
    })),
    protectedUntil: availability.protectedUntil,
  };
}

export type {
  Availability,
  Cid,
  Cursor,
  Decision,
  Entry,
  Id,
  Inspection,
  KernelInfo,
  KeyId,
  Member,
  Node,
  Presence,
  Process,
  Roster,
  SignedJws,
  Snapshot,
  U64,
  Verdict,
};
