import { resolveWikiLink } from "./wiki-index.js";

const SAFE_EXTERNAL_SCHEMES = new Set(["https:", "http:", "mailto:"]);
// eslint-disable-next-line no-control-regex
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007f-\u009f]+/g;

export type SanitizedLink =
  | { kind: "anchor"; fragment: string }
  | { kind: "internal"; path: string; fragment?: string }
  | { kind: "external"; href: string }
  | { kind: "blocked"; reason: string };

/**
 * Normalize raw href strings to detect obfuscated protocols such as
 * "  JaVa\tScRiPt:alert(1)" or percent-encoded schemes.
 */
function extractProtocol(raw: string): string | null {
  const stripped = raw.replace(CONTROL_OR_SPACE_RE, "");
  let decoded = stripped;
  try {
    decoded = decodeURIComponent(stripped).replace(CONTROL_OR_SPACE_RE, "");
  } catch {
    // Keep stripped value if percent-encoding is malformed
  }
  const colonIdx = decoded.indexOf(":");
  if (colonIdx <= 0) return null;
  const beforeColon = decoded.slice(0, colonIdx);
  // Relative paths with slash/query/hash before colon are not schemes
  if (/[/?#\\]/.test(beforeColon)) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*$/.test(beforeColon)) {
    return `${beforeColon.toLowerCase()}:`;
  }
  return "invalid:";
}

function isOutOfRootPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return true;
  }
  let depth = 0;
  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      depth -= 1;
      if (depth < 0) return true;
    } else {
      depth += 1;
    }
  }
  return false;
}

export function sanitizeWikiLink(
  rawHref: string | undefined,
  currentPagePath: string,
  knownPaths: ReadonlySet<string>,
): SanitizedLink {
  if (!rawHref) return { kind: "blocked", reason: "empty_href" };
  const trimmed = rawHref.trim();
  if (!trimmed) return { kind: "blocked", reason: "empty_href" };

  if (trimmed.startsWith("#")) {
    return { kind: "anchor", fragment: trimmed.slice(1) };
  }

  // Reject protocol-relative URLs (//evil.example) and backslashes
  if (trimmed.startsWith("//") || trimmed.includes("\\")) {
    return { kind: "blocked", reason: "unsafe_path" };
  }

  const protocol = extractProtocol(trimmed);
  if (protocol !== null) {
    if (SAFE_EXTERNAL_SCHEMES.has(protocol)) {
      return { kind: "external", href: trimmed };
    }
    return { kind: "blocked", reason: `disallowed_protocol:${protocol}` };
  }

  // Relative link: resolve against current page inside the bundle root
  const resolved = resolveWikiLink(currentPagePath, trimmed, knownPaths);
  if (resolved) {
    return {
      kind: "internal",
      path: resolved.path,
      ...(resolved.anchor ? { fragment: resolved.anchor } : {}),
    };
  }

  const hashIdx = trimmed.indexOf("#");
  const pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  if (isOutOfRootPath(pathPart)) {
    return { kind: "blocked", reason: "out_of_root_path" };
  }

  return { kind: "blocked", reason: "unresolved_internal_link" };
}

export function sanitizeWikiImageSrc(
  rawSrc: string | undefined,
): { safe: true; src: string } | { safe: false; reason: string } {
  if (!rawSrc) return { safe: false, reason: "empty_src" };
  const trimmed = rawSrc.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return { safe: false, reason: "unsafe_src" };
  }
  const protocol = extractProtocol(trimmed);
  if (protocol !== null) {
    if (protocol === "https:" || protocol === "http:") {
      return { safe: true, src: trimmed };
    }
    return { safe: false, reason: `disallowed_protocol:${protocol}` };
  }
  if (isOutOfRootPath(trimmed)) {
    return { safe: false, reason: "out_of_root_path" };
  }
  return { safe: true, src: trimmed };
}

/**
 * URL transform callback for react-markdown: blocks dangerous schemes and
 * out-of-root paths while preserving safe external links and relative wiki links
 * for custom anchor/image components to resolve.
 */
export function wikiUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("#")) return trimmed;
  if (trimmed.startsWith("//") || trimmed.includes("\\")) return "";
  const protocol = extractProtocol(trimmed);
  if (protocol !== null) {
    return SAFE_EXTERNAL_SCHEMES.has(protocol) ? trimmed : "";
  }
  return trimmed;
}
