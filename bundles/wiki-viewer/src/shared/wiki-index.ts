import type {
  WikiFrontmatter,
  WikiHeading,
  WikiManifest,
  WikiNavGroup,
  WikiPageMeta,
  WikiSearchResult,
} from "./model.js";

export interface WikiIndex {
  readonly nav: WikiNavGroup[];
  readonly pages: Record<string, WikiPageMeta>;
  readonly orderedPaths: string[];
}

export function normalizeBundlePath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (!trimmed) return "";
  const parts = trimmed
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === "..") {
      if (resolved.length === 0) return "";
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/");
}

export function stripYamlFrontmatter(raw: string): string {
  return parseFrontmatter(raw).body;
}

export function parseFrontmatter(raw: string): {
  readonly frontmatter: WikiFrontmatter;
  readonly body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatter: {}, body: raw };
  }
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx < 0) {
    return { frontmatter: {}, body: raw };
  }
  const afterClose = normalized.slice(endIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith("\n")) {
    return { frontmatter: {}, body: raw };
  }
  const yamlBlock = normalized.slice(4, endIdx);
  const body = afterClose.startsWith("\n") ? afterClose.slice(1) : afterClose;
  const frontmatter: Record<string, unknown> = {};

  for (const line of yamlBlock.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const rawValue = trimmed.slice(colon + 1).trim();
    if (!key) continue;
    if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
      const items = rawValue
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
      frontmatter[key] = items;
    } else {
      frontmatter[key] = rawValue.replace(/^["']|["']$/g, "");
    }
  }

  return { frontmatter, body };
}

export function headingBaseSlug(text: string): string {
  const slug = text
    .toLowerCase()
    .trim()
    .replace(/[`*_~()[\]{}!?.:,;'"]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}

export function createHeadingSlugger(): (text: string) => string {
  const counts = new Map<string, number>();
  return (text: string) => {
    const base = headingBaseSlug(text);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${String(seen)}`;
  };
}

export function extractHeadings(markdownBody: string): WikiHeading[] {
  const headings: WikiHeading[] = [];
  const slugger = createHeadingSlugger();
  let inFence = false;
  let fenceChar = "";

  for (const rawLine of markdownBody.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      continue;
    }
    if (inFence) continue;

    const match = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(trimmed);
    if (match) {
      const depth = match[1]!.length;
      const text = match[2]!.trim();
      headings.push({
        depth,
        text,
        slug: slugger(text),
      });
    }
  }
  return headings;
}

export function extractMarkdownLinks(markdownBody: string): string[] {
  const links: string[] = [];
  let inFence = false;
  const cleanedLines: string[] = [];
  for (const line of markdownBody.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      cleanedLines.push(line.replace(/`[^`]*`/g, ""));
    }
  }
  const text = cleanedLines.join("\n");
  const re = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) links.push(m[1]);
  }
  return links;
}

export function resolveWikiLink(
  fromPagePath: string,
  rawHref: string,
  knownPages: ReadonlySet<string>,
): { readonly path: string; readonly anchor?: string } | null {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;

  const hashIdx = trimmed.indexOf("#");
  const pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const anchor = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : undefined;
  if (!pathPart) return null;

  const cleanPathPart = pathPart.split("?")[0] ?? "";
  const fromDir = fromPagePath.includes("/")
    ? fromPagePath.slice(0, fromPagePath.lastIndexOf("/"))
    : "";
  const combined = cleanPathPart.startsWith("/")
    ? cleanPathPart.slice(1)
    : fromDir
      ? `${fromDir}/${cleanPathPart}`
      : cleanPathPart;
  const normalized = normalizeBundlePath(combined);
  if (!normalized) return null;

  if (knownPages.has(normalized)) {
    return anchor ? { path: normalized, anchor } : { path: normalized };
  }
  if (!normalized.toLowerCase().endsWith(".md")) {
    const withMd = `${normalized}.md`;
    if (knownPages.has(withMd)) {
      return anchor ? { path: withMd, anchor } : { path: withMd };
    }
  }
  return null;
}

function summarizeBody(body: string): string {
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (
      !line ||
      line.startsWith("#") ||
      line.startsWith("```") ||
      line.startsWith("---")
    ) {
      continue;
    }
    const plain = line
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[`*_~]/g, "")
      .trim();
    if (plain) {
      return plain.length > 180 ? `${plain.slice(0, 177)}...` : plain;
    }
  }
  return "";
}

function derivePageTitle(
  path: string,
  frontmatter: WikiFrontmatter,
  headings: readonly WikiHeading[],
  explicitTitle?: string,
): string {
  if (explicitTitle && explicitTitle.trim()) return explicitTitle.trim();
  if (typeof frontmatter.title === "string" && frontmatter.title.trim()) {
    return frontmatter.title.trim();
  }
  const h1 = headings.find((h) => h.depth === 1);
  if (h1 && h1.text.trim()) return h1.text.trim();
  const base = path.split("/").pop() ?? path;
  return (
    base.replace(/\.(md|markdown)$/i, "").replace(/[-_]+/g, " ") || "Untitled"
  );
}

function extractTags(frontmatter: WikiFrontmatter): string[] {
  const raw = frontmatter.tags;
  if (Array.isArray(raw)) {
    return raw.filter(
      (item): item is string =>
        typeof item === "string" && item.trim().length > 0,
    );
  }
  if (typeof raw === "string" && raw.trim()) {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function buildWikiIndex(
  manifest: WikiManifest,
  files: ReadonlyMap<string, string>,
): WikiIndex {
  const knownPages = new Set<string>(files.keys());
  const explicitTitles = new Map<string, string>();
  const groupByPath = new Map<string, string>();
  const orderedPaths: string[] = [];
  const seen = new Set<string>();

  const nav: WikiNavGroup[] = [];
  for (const group of manifest.nav) {
    const items: Array<{ path: string; title: string }> = [];
    for (const item of group.items) {
      const normalized = normalizeBundlePath(item.path);
      if (!normalized || !files.has(normalized)) continue;
      if (item.title) explicitTitles.set(normalized, item.title);
      groupByPath.set(normalized, group.group);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        orderedPaths.push(normalized);
      }
      const raw = files.get(normalized) ?? "";
      const { frontmatter, body } = parseFrontmatter(raw);
      const headings = extractHeadings(body);
      items.push({
        path: normalized,
        title: derivePageTitle(normalized, frontmatter, headings, item.title),
      });
    }
    if (items.length > 0) {
      nav.push({ group: group.group, items });
    }
  }

  const unlisted = [...files.keys()]
    .filter((p) => !seen.has(p))
    .sort((a, b) => a.localeCompare(b));
  for (const p of unlisted) {
    seen.add(p);
    orderedPaths.push(p);
  }

  const outgoingByPath = new Map<string, string[]>();
  const backlinksByPath = new Map<string, Set<string>>();
  for (const p of orderedPaths) {
    backlinksByPath.set(p, new Set());
  }

  const parsedByPath = new Map<
    string,
    {
      frontmatter: WikiFrontmatter;
      body: string;
      headings: WikiHeading[];
      wordCount: number;
      lineCount: number;
    }
  >();

  for (const p of orderedPaths) {
    const raw = files.get(p) ?? "";
    const { frontmatter, body } = parseFrontmatter(raw);
    const headings = extractHeadings(body);
    const links = extractMarkdownLinks(body);
    const outgoing = new Set<string>();
    for (const href of links) {
      const resolved = resolveWikiLink(p, href, knownPages);
      if (resolved && resolved.path !== p) {
        outgoing.add(resolved.path);
        backlinksByPath.get(resolved.path)?.add(p);
      }
    }
    outgoingByPath.set(
      p,
      [...outgoing].sort((a, b) => a.localeCompare(b)),
    );
    const words = body.trim() ? body.trim().split(/\s+/).length : 0;
    const lines = raw.length === 0 ? 0 : raw.split(/\r?\n/).length;
    parsedByPath.set(p, {
      frontmatter,
      body,
      headings,
      wordCount: words,
      lineCount: lines,
    });
  }

  const pages: Record<string, WikiPageMeta> = {};
  for (let i = 0; i < orderedPaths.length; i += 1) {
    const p = orderedPaths[i]!;
    const parsed = parsedByPath.get(p)!;
    const title = derivePageTitle(
      p,
      parsed.frontmatter,
      parsed.headings,
      explicitTitles.get(p),
    );
    pages[p] = {
      path: p,
      title,
      summary: summarizeBody(parsed.body),
      group: groupByPath.get(p) ?? null,
      tags: extractTags(parsed.frontmatter),
      headings: parsed.headings,
      outgoingLinks: outgoingByPath.get(p) ?? [],
      backlinks: [...(backlinksByPath.get(p) ?? [])].sort((a, b) =>
        a.localeCompare(b),
      ),
      prevPath: i > 0 ? orderedPaths[i - 1]! : null,
      nextPath: i + 1 < orderedPaths.length ? orderedPaths[i + 1]! : null,
      frontmatter: parsed.frontmatter,
      wordCount: parsed.wordCount,
      lineCount: parsed.lineCount,
    };
  }

  return { nav, pages, orderedPaths };
}

export function searchWikiPages(
  index: WikiIndex,
  files: ReadonlyMap<string, string>,
  query: string,
  limit = 20,
): WikiSearchResult[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const results: WikiSearchResult[] = [];

  for (const path of index.orderedPaths) {
    const meta = index.pages[path];
    if (!meta) continue;
    const raw = files.get(path) ?? "";
    const body = stripYamlFrontmatter(raw);
    const haystack = `${meta.title}\n${body}`.toLowerCase();
    let count = 0;
    let idx = haystack.indexOf(needle);
    while (idx >= 0) {
      count += 1;
      idx = haystack.indexOf(needle, idx + needle.length);
    }
    if (count === 0) continue;

    const bodyLower = body.toLowerCase();
    const matchIdx = bodyLower.indexOf(needle);
    let snippet = meta.summary;
    if (matchIdx >= 0) {
      const start = Math.max(0, matchIdx - 60);
      const end = Math.min(body.length, matchIdx + needle.length + 100);
      snippet = body.slice(start, end).replace(/\s+/g, " ").trim();
      if (start > 0) snippet = `...${snippet}`;
      if (end < body.length) snippet = `${snippet}...`;
    }
    results.push({
      path: meta.path,
      title: meta.title,
      group: meta.group,
      snippet,
      matchCount: count,
    });
  }

  results.sort(
    (a, b) => b.matchCount - a.matchCount || a.path.localeCompare(b.path),
  );
  return results.slice(0, Math.max(1, limit));
}
