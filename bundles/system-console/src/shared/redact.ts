export const MAX_MCP_FRAME_BYTES = 65_536;
/**
 * Leave headroom for JSON-RPC 2.0 envelope, MCP result wrapper, and JSON escaping.
 */
export const MAX_MCP_PAYLOAD_BYTES = 56_000;

export const POLL_BACKOFF_MIN_MS = 5_000;
export const POLL_BACKOFF_MAX_MS = 60_000;

const utf8Encoder = new TextEncoder();

const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT_RE =
  /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g;
const URL_USERINFO_RE = /\b(https?:\/\/|wss?:\/\/)([^/\s@:]+:[^/\s@]+)@/gi;
const QUERY_SECRET_RE =
  /([?&](?:token|access_token|refresh_token|id_token|secret|key|auth|capability|cap|code|sig|signature|password|passwd|apikey|api_key|session_token)=)([^&\s"'<>#]+)/gi;
const CAPABILITY_PATH_RE =
  /(\/(?:cap|capability|token|secret)\/)([A-Za-z0-9._~-]{12,})/gi;
const INLINE_SECRET_RE =
  /\b(authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|capability[_-]?url|secret|token|password|passwd)(\s*[:=]\s*)(["']?)([^\s,;'"`<>&#]{6,})\3/gi;

/**
 * Mask bearer tokens, JWTs, capability URLs, URL userinfo, and inline secrets
 * so logs, Handoff Notes, errors, and endpoints can be safely rendered as plain text.
 */
export function maskSensitiveText(input: string): string {
  if (input.length === 0) return input;
  return input
    .replace(JWT_RE, "[REDACTED_JWT]")
    .replace(BEARER_RE, "$1[REDACTED]")
    .replace(URL_USERINFO_RE, "$1[REDACTED]@")
    .replace(QUERY_SECRET_RE, "$1[REDACTED]")
    .replace(CAPABILITY_PATH_RE, "$1[REDACTED]")
    .replace(INLINE_SECRET_RE, "$1$2$3[REDACTED]$3");
}

export function maskOptionalText(
  input: string | null | undefined,
): string | null {
  if (input === null || input === undefined) return null;
  return maskSensitiveText(input);
}

export function truncateMaskedText(
  input: string | null | undefined,
  maxChars: number,
): { readonly text: string | null; readonly truncated: boolean } {
  if (input === null || input === undefined) {
    return { text: null, truncated: false };
  }
  const masked = maskSensitiveText(input);
  if (masked.length <= maxChars) {
    return { text: masked, truncated: false };
  }
  return {
    text: `${masked.slice(0, Math.max(0, maxChars - 1))}…`,
    truncated: true,
  };
}

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

export function jsonUtf8ByteLength(value: unknown): number {
  return utf8ByteLength(JSON.stringify(value));
}

/**
 * Exponential backoff between 5s and 60s with ±20% jitter for foreground fallback polling.
 */
export function computeBackoffDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const base = Math.min(
    POLL_BACKOFF_MIN_MS * 2 ** safeAttempt,
    POLL_BACKOFF_MAX_MS,
  );
  const rand = Math.min(1, Math.max(0, random()));
  const jitterFactor = 0.8 + 0.4 * rand;
  return Math.round(
    Math.min(
      POLL_BACKOFF_MAX_MS,
      Math.max(POLL_BACKOFF_MIN_MS, base * jitterFactor),
    ),
  );
}
