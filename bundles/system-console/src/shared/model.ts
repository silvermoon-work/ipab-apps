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
export const DEFAULT_L1_LIST_LIMIT = 25;
export const MAX_L1_LIST_LIMIT = 50;
export const DEFAULT_NOTE_HISTORY_LIMIT = 20;
export const MAX_NOTE_HISTORY_LIMIT = 50;
export const DEFAULT_APPS_BINDINGS_LIMIT = 50;
export const MAX_APPS_BINDINGS_LIMIT = 100;
export const MAX_ACTIVITY_WAIT_TIMEOUT_MS = 5_000;
export const DEFAULT_ACTIVITY_WAIT_TIMEOUT_MS = 2_500;
export const MAX_ACTIVITY_WAIT_BYTES = 16_384;

export type ConsoleTabId =
  | "kernel"
  | "content"
  | "sessions"
  | "trust"
  | "services"
  | "activities"
  | "apps"
  | "gateway";

export type ModuleStatus =
  "loading" | "ready" | "empty" | "unavailable" | "stale";

export interface ModuleState {
  readonly status: ModuleStatus;
  readonly reason: string | null;
  readonly updatedAt: string | null;
}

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

export const l1HostStatusInputSchema = z.object({}).strict();

export const l1ServicesInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list"),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(MAX_L1_LIST_LIMIT).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("inspect"),
      serviceId: nonEmptyIdSchema,
    })
    .strict(),
]);

export type L1ServicesRequest = z.infer<typeof l1ServicesInputSchema>;

export const l1ActivitiesInputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list"),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(MAX_L1_LIST_LIMIT).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("inspect"),
      activityId: nonEmptyIdSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("read_logs"),
      activityId: nonEmptyIdSchema,
      offset: u64StringSchema.nullable().optional(),
      limit: z.number().int().min(1).max(MAX_LOG_READ_LIMIT).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("note_history"),
      activityId: nonEmptyIdSchema,
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(MAX_NOTE_HISTORY_LIMIT).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("wait"),
      activityId: nonEmptyIdSchema,
      afterSeq: z.number().int().min(0).optional(),
      snapshotTail: z.number().int().min(0).optional(),
      timeoutMs: z
        .number()
        .int()
        .min(0)
        .max(MAX_ACTIVITY_WAIT_TIMEOUT_MS)
        .optional(),
      maxBytes: z
        .number()
        .int()
        .min(256)
        .max(MAX_ACTIVITY_WAIT_BYTES)
        .optional(),
    })
    .strict(),
]);

export type L1ActivitiesRequest = z.infer<typeof l1ActivitiesInputSchema>;

export const l1AppsBindingsInputSchema = z
  .object({
    root: nonEmptyIdSchema.nullable().optional(),
    appsOffset: z.number().int().min(0).optional(),
    appsLimit: z.number().int().min(1).max(MAX_APPS_BINDINGS_LIMIT).optional(),
    bindingsOffset: z.number().int().min(0).optional(),
    bindingsLimit: z
      .number()
      .int()
      .min(1)
      .max(MAX_APPS_BINDINGS_LIMIT)
      .optional(),
  })
  .strict();

export type L1AppsBindingsRequest = z.infer<typeof l1AppsBindingsInputSchema>;

export type L1EventMode = "sse" | "polling" | "unavailable";

export interface L1EventsState {
  readonly available: boolean;
  readonly mode: L1EventMode;
  readonly version: number;
  readonly connected: boolean;
  readonly stale: boolean;
  readonly servicesVersion: number;
  readonly activitiesVersion: number;
  readonly gatewayVersion: number;
  readonly lastCursor: Cursor | null;
  readonly lastEventAt: string | null;
  readonly lastError: string | null;
}

export interface ConsoleEventsState {
  readonly version: number;
  readonly connected: boolean;
  readonly stale: boolean;
  readonly contentVersion: number;
  readonly sessionsVersion: number;
  readonly trustVersion: number;
  readonly lastCursor: Cursor | null;
  readonly lastError: string | null;
  readonly l1?: L1EventsState;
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

export interface L1RunSummaryDto {
  readonly runId: string;
  readonly status: string;
  readonly sessionId: string | null;
  readonly exitKind: string | null;
  readonly exitCode: number | null;
  readonly exitSignal: number | null;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

export interface L1GrantSummaryDto {
  readonly grantId: string;
  readonly active: boolean;
  readonly approvedEpoch: string;
  readonly revokedReason: string | null;
  readonly createdAt: string;
}

export interface L1ServiceSummaryDto {
  readonly serviceId: string;
  readonly appCid: string;
  readonly enabled: boolean;
  readonly desired: string;
  readonly authorized: boolean;
  readonly runtimeStatus: string;
  readonly consecutiveFailures: number;
  readonly totalRestarts: number;
  readonly nextRetryAt: string | null;
  readonly lastError: string | null;
  readonly lastErrorTruncated: boolean;
  readonly activeRun: L1RunSummaryDto | null;
  readonly updatedAt: string;
}

export interface L1ServiceDetailDto extends L1ServiceSummaryDto {
  readonly configRevision: number;
  readonly restartPolicy: string;
  readonly contractVersion: string;
  readonly argvTemplate: readonly string[];
  readonly runGeneration: number;
  readonly failureWindowStartedAt: string | null;
  readonly activeGrant: L1GrantSummaryDto | null;
}

export type L1ServicesResponse =
  | {
      readonly action: "list";
      readonly available: true;
      readonly services: readonly L1ServiceSummaryDto[];
      readonly total: number;
      readonly offset: number;
      readonly limit: number;
      readonly hasMore: boolean;
      readonly checkedAt: string;
    }
  | {
      readonly action: "list";
      readonly available: false;
      readonly reason: string;
      readonly checkedAt: string;
    }
  | {
      readonly action: "inspect";
      readonly available: true;
      readonly service: L1ServiceDetailDto;
      readonly checkedAt: string;
    }
  | {
      readonly action: "inspect";
      readonly available: false;
      readonly serviceId: string;
      readonly reason: string;
      readonly checkedAt: string;
    };

export interface L1AttachmentSummaryDto {
  readonly attachmentId: string;
  readonly participantId: string;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface L1NoteCurrentDto {
  readonly activityId: string;
  readonly version: number;
  readonly text: string | null;
  readonly textTruncated: boolean;
  readonly author: string | null;
  readonly operationId: string | null;
  readonly updatedAt: string | null;
}

export interface L1NoteHistoryEntryDto {
  readonly version: number;
  readonly text: string | null;
  readonly textTruncated: boolean;
  readonly author: string;
  readonly operationId: string;
  readonly createdAt: string;
}

export interface L1ActivitySummaryDto {
  readonly activityId: string;
  readonly appCid: string;
  readonly targetId: string | null;
  readonly lifecycle: string;
  readonly processState: string;
  readonly linkState: string;
  readonly operationState: string;
  readonly attachmentCount: number;
  readonly activeRunStatus: string | null;
  readonly sessionId: string | null;
  readonly detachedSince: string | null;
  readonly lastInteractionAt: string;
  readonly updatedAt: string;
}

export interface L1ActivityDetailDto extends L1ActivitySummaryDto {
  readonly createdAt: string;
  readonly activeRun: L1RunSummaryDto | null;
  readonly attachments: readonly L1AttachmentSummaryDto[];
  readonly note: L1NoteCurrentDto;
  readonly noteAvailable: boolean;
  readonly noteError: string | null;
}

export interface L1ActivityEventSummaryDto {
  readonly seq: number;
  readonly kind: string;
  readonly at: string;
  readonly reason: string | null;
  readonly submissionId: string | null;
}

export type L1ActivitiesResponse =
  | {
      readonly action: "list";
      readonly available: true;
      readonly activities: readonly L1ActivitySummaryDto[];
      readonly total: number;
      readonly offset: number;
      readonly limit: number;
      readonly hasMore: boolean;
      readonly checkedAt: string;
    }
  | {
      readonly action: "list";
      readonly available: false;
      readonly reason: string;
      readonly checkedAt: string;
    }
  | {
      readonly action: "inspect";
      readonly available: true;
      readonly activity: L1ActivityDetailDto;
      readonly checkedAt: string;
    }
  | {
      readonly action: "inspect";
      readonly available: false;
      readonly activityId: string;
      readonly reason: string;
      readonly checkedAt: string;
    }
  | {
      readonly action: "read_logs";
      readonly available: true;
      readonly activityId: string;
      readonly first: U64;
      readonly next: U64;
      readonly end: U64;
      readonly text: string;
      readonly byteLength: number;
      readonly gapDetected: boolean;
      readonly hasMore: boolean;
      readonly checkedAt: string;
    }
  | {
      readonly action: "read_logs";
      readonly available: false;
      readonly activityId: string;
      readonly reason: string;
      readonly checkedAt: string;
    }
  | {
      readonly action: "note_history";
      readonly available: true;
      readonly activityId: string;
      readonly entries: readonly L1NoteHistoryEntryDto[];
      readonly total: number;
      readonly offset: number;
      readonly limit: number;
      readonly hasMore: boolean;
      readonly checkedAt: string;
    }
  | {
      readonly action: "note_history";
      readonly available: false;
      readonly activityId: string;
      readonly reason: string;
      readonly checkedAt: string;
    }
  | {
      readonly action: "wait";
      readonly available: true;
      readonly activityId: string;
      readonly events: readonly L1ActivityEventSummaryDto[];
      readonly nextSeq: number;
      readonly snapshotTail: number;
      readonly hasMore: boolean;
      readonly timedOut: boolean;
      readonly terminated: boolean;
      readonly gapDetected: boolean;
      readonly reason: string | null;
      readonly checkedAt: string;
    }
  | {
      readonly action: "wait";
      readonly available: false;
      readonly activityId: string;
      readonly reason: string;
      readonly checkedAt: string;
    };

export type AppEntryStatus = "ok" | "mismatch";
export type BindingMatchStatus = "matched" | "unregistered" | "mismatch";

export interface RegisteredAppDto {
  readonly name: string;
  readonly path: string;
  readonly cid: Cid;
  readonly kind: string;
  readonly status: AppEntryStatus;
  readonly issue: string | null;
}

export interface SchemaBindingDto {
  readonly schema: string;
  readonly path: string;
  readonly targetCid: Cid;
  readonly kind: string;
  readonly matchedAliases: readonly string[];
  readonly status: BindingMatchStatus;
  readonly issue: string | null;
}

export interface FallbackBindingDto {
  readonly present: boolean;
  readonly path: string;
  readonly targetCid: Cid | null;
  readonly kind: string | null;
  readonly matchedAliases: readonly string[];
  readonly status: BindingMatchStatus | "unset";
  readonly issue: string | null;
}

export interface L1AppsBindingsResponse {
  readonly headCid: Cid;
  readonly apps: readonly RegisteredAppDto[];
  readonly totalApps: number;
  readonly appsOffset: number;
  readonly appsLimit: number;
  readonly appsHasMore: boolean;
  readonly bindings: readonly SchemaBindingDto[];
  readonly totalBindings: number;
  readonly bindingsOffset: number;
  readonly bindingsLimit: number;
  readonly bindingsHasMore: boolean;
  readonly fallback: FallbackBindingDto;
  readonly truncatedScan: boolean;
  readonly checkedAt: string;
}

export interface L1WatchdogStatusDto {
  readonly state: string;
  readonly pid: number | null;
  readonly restartCount: number;
  readonly shutdownFence: boolean;
  readonly kernelReachable: boolean;
  readonly kernelVersion: string | null;
  readonly kernelBoot: string | null;
}

export interface L1GatewayMemberStatusDto {
  readonly deviceId: string;
  readonly authorized: boolean;
  readonly connected: boolean;
  readonly activeConnections: number;
  readonly activeStreams: number;
  readonly lastSuccessAt: string | null;
}

export interface L1GatewayStatusDto {
  readonly enabled: boolean | null;
  readonly state: string;
  readonly listening: boolean;
  readonly reason: string | null;
  readonly endpoint: string | null;
  readonly lastSuccessAt: string | null;
  readonly members: readonly L1GatewayMemberStatusDto[];
  readonly membersAvailable: boolean;
}

export type L1HostStatusResponseDto =
  | {
      readonly available: true;
      readonly deviceId: string;
      readonly workbenchRunId: string;
      readonly stateHash: string;
      readonly trustUnavailable: boolean;
      readonly shutdownFence: boolean;
      readonly watchdog: L1WatchdogStatusDto;
      readonly gateway: L1GatewayStatusDto;
      readonly events: L1EventsState;
      readonly checkedAt: string;
    }
  | {
      readonly available: false;
      readonly reason: string;
      readonly events: L1EventsState;
      readonly checkedAt: string;
    };

export interface ConsoleClientPort {
  kernelOverview(): Promise<KernelOverviewResponse>;
  events(): Promise<ConsoleEventsState>;
  contentBrowse(request: ContentBrowseRequest): Promise<ContentBrowseResponse>;
  sessionQuery(request: SessionQueryRequest): Promise<SessionQueryResponse>;
  sessionStop(request: SessionStopRequest): Promise<SessionActionResponse>;
  sessionKill(request: SessionKillRequest): Promise<SessionActionResponse>;
  trustOverview(request: TrustOverviewRequest): Promise<TrustOverviewResponse>;
  l1HostStatus(): Promise<L1HostStatusResponseDto>;
  l1Services(request: L1ServicesRequest): Promise<L1ServicesResponse>;
  l1Activities(request: L1ActivitiesRequest): Promise<L1ActivitiesResponse>;
  l1AppsBindings(
    request?: L1AppsBindingsRequest,
  ): Promise<L1AppsBindingsResponse>;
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
