import { createHash } from "node:crypto";
import { basename } from "node:path";
import { parseData, safePath } from "@ipab/bundle";
import {
  pathsConflict,
  readViewerFile,
  type ViewerBundleReader,
} from "@ipab/viewer-sdk";
import {
  chunkTextToBase64Parts,
  DEFAULT_CHUNK_BYTES,
} from "../shared/chunking.js";
import {
  WIKI_INLINE_PAGE_LIMIT_BYTES,
  WIKI_MAX_PAGE_BYTES,
  type WikiManifest,
  type WikiMode,
  type WikiModel,
  type WikiPageContent,
} from "../shared/model.js";
import {
  buildWikiIndex,
  extractHeadings,
  normalizeBundlePath,
  parseFrontmatter,
  stripYamlFrontmatter,
  type WikiIndex,
} from "../shared/wiki-index.js";
import type {
  EditableFilePatch,
  EditableSaveContext,
} from "./editable-runtime.js";

const MAX_MANIFEST_BYTES = 512 * 1024;
const encoder = new TextEncoder();

export interface LoadedWiki {
  readonly snapshotKey: string;
  readonly mode: WikiMode;
  readonly entryPath: string;
  readonly typePath: string;
  readonly manifest: WikiManifest;
  readonly files: Map<string, string>;
  readonly index: WikiIndex;
  readonly rootCid: string | null;
}

const snapshots = new Map<string, LoadedWiki>();

function decodeUtf8Strict(bytes: Uint8Array, path: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch (cause) {
    throw new Error(`Wiki file must be valid UTF-8: ${path}`, { cause });
  }
}

export function isMarkdownPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

export function isMarkdownContentType(contentType: string): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime === "text/markdown";
}

export function isYamlPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".yaml") || lower.endsWith(".yml");
}

function titleFromFilename(filePath: string): string {
  const base = basename(filePath).replace(/\.(md|markdown)$/i, "");
  if (!base) return "Document";
  return base.replace(/[-_]+/g, " ");
}

function deriveSingleDocTitle(
  filePath: string,
  rawMarkdown: string,
  bundleTitle?: string,
): string {
  const { frontmatter, body } = parseFrontmatter(rawMarkdown);
  if (typeof frontmatter.title === "string" && frontmatter.title.trim()) {
    return frontmatter.title.trim();
  }
  const headings = extractHeadings(body);
  const h1 = headings.find((h) => h.depth === 1);
  if (h1 && h1.text.trim()) {
    return h1.text.trim();
  }
  if (bundleTitle && bundleTitle.trim()) {
    return bundleTitle.trim();
  }
  return titleFromFilename(filePath);
}

export function validateSafeBundlePath(rawPath: string, label: string): string {
  if (
    !rawPath ||
    rawPath.includes("\0") ||
    rawPath.includes("\\") ||
    rawPath.startsWith("/") ||
    /^[a-zA-Z]:/.test(rawPath)
  ) {
    throw new Error(`Invalid ${label} path: ${rawPath}`);
  }
  for (const part of rawPath.split("/")) {
    if (part === "..") {
      throw new Error(`Out-of-root ${label} path is not allowed: ${rawPath}`);
    }
  }
  const normalized = normalizeBundlePath(rawPath);
  if (!normalized) {
    throw new Error(`Invalid ${label} path: ${rawPath}`);
  }
  safePath(normalized);
  return normalized;
}

export function parseWikiManifest(raw: unknown): WikiManifest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid wiki.yaml: expected a YAML mapping object.");
  }
  const obj = raw as Record<string, unknown>;
  const title =
    typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "";
  if (!title) {
    throw new Error("Invalid wiki.yaml: missing required non-empty 'title'.");
  }
  const description =
    typeof obj.description === "string" ? obj.description.trim() : "";
  const home =
    typeof obj.home === "string" && obj.home.trim() ? obj.home.trim() : "";
  if (!home) {
    throw new Error("Invalid wiki.yaml: missing required non-empty 'home'.");
  }
  if (!Array.isArray(obj.nav)) {
    throw new Error("Invalid wiki.yaml: 'nav' must be an array of groups.");
  }

  const nav: WikiManifest["nav"] = [];
  for (const rawGroup of obj.nav) {
    if (
      typeof rawGroup !== "object" ||
      rawGroup === null ||
      Array.isArray(rawGroup)
    ) {
      throw new Error("Invalid wiki.yaml: each nav entry must be an object.");
    }
    const g = rawGroup as Record<string, unknown>;
    const groupName =
      typeof g.group === "string" && g.group.trim()
        ? g.group.trim()
        : typeof g.title === "string" && g.title.trim()
          ? g.title.trim()
          : "";
    if (!groupName) {
      throw new Error(
        "Invalid wiki.yaml: each nav group requires a non-empty 'group' name.",
      );
    }
    if (!Array.isArray(g.items)) {
      throw new Error(
        `Invalid wiki.yaml: nav group "${groupName}" must have an 'items' array.`,
      );
    }
    const items: Array<{ path: string; title?: string }> = [];
    for (const rawItem of g.items) {
      if (typeof rawItem === "string" && rawItem.trim()) {
        items.push({ path: rawItem.trim() });
      } else if (
        typeof rawItem === "object" &&
        rawItem !== null &&
        !Array.isArray(rawItem)
      ) {
        const it = rawItem as Record<string, unknown>;
        if (typeof it.path !== "string" || !it.path.trim()) {
          throw new Error(
            `Invalid wiki.yaml: nav item in "${groupName}" missing 'path'.`,
          );
        }
        items.push(
          typeof it.title === "string" && it.title.trim()
            ? { path: it.path.trim(), title: it.title.trim() }
            : { path: it.path.trim() },
        );
      } else {
        throw new Error(
          `Invalid wiki.yaml: invalid nav item in group "${groupName}".`,
        );
      }
    }
    nav.push({ group: groupName, items });
  }

  return { title, description, home, nav };
}

function validateManifestInvariants(
  manifest: WikiManifest,
  files: ReadonlyMap<string, string>,
): void {
  const home = validateSafeBundlePath(manifest.home, "home");
  if (!files.has(home)) {
    throw new Error(`Wiki manifest home page does not exist: ${home}`);
  }
  const seenNavPaths = new Set<string>();
  for (const group of manifest.nav) {
    for (const item of group.items) {
      const itemPath = validateSafeBundlePath(item.path, "nav item");
      if (seenNavPaths.has(itemPath)) {
        throw new Error(`Duplicate page path in wiki.yaml nav: ${itemPath}`);
      }
      seenNavPaths.add(itemPath);
      if (!files.has(itemPath)) {
        throw new Error(
          `Wiki manifest nav item does not exist in bundle: ${itemPath}`,
        );
      }
    }
  }
}

function computeSnapshotKey(
  mode: WikiMode,
  entryPath: string,
  typePath: string,
  manifest: WikiManifest,
  files: ReadonlyMap<string, string>,
  rootCid: string | null,
): string {
  const sortedEntries = [...files.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  return createHash("sha256")
    .update(
      JSON.stringify([
        mode,
        entryPath,
        typePath,
        rootCid,
        manifest,
        sortedEntries,
      ]),
    )
    .digest("hex");
}

function storeLoadedWiki(input: {
  readonly mode: WikiMode;
  readonly entryPath: string;
  readonly typePath: string;
  readonly manifest: WikiManifest;
  readonly files: Map<string, string>;
  readonly rootCid: string | null;
}): LoadedWiki {
  const index = buildWikiIndex(input.manifest, input.files);
  const snapshotKey = computeSnapshotKey(
    input.mode,
    input.entryPath,
    input.typePath,
    input.manifest,
    input.files,
    input.rootCid,
  );
  const loaded: LoadedWiki = {
    snapshotKey,
    mode: input.mode,
    entryPath: input.entryPath,
    typePath: input.typePath,
    manifest: input.manifest,
    files: input.files,
    index,
    rootCid: input.rootCid,
  };
  snapshots.set(snapshotKey, loaded);
  return loaded;
}

export function getLoadedWiki(model: Readonly<WikiModel>): LoadedWiki {
  const key = model.snapshotKey;
  if (key) {
    const existing = snapshots.get(key);
    if (existing) return existing;
  }
  throw new Error("Wiki content snapshot is unavailable; reload the Bundle.");
}

export function buildPageContent(
  loaded: LoadedWiki,
  pagePath: string,
  revision: number,
  options?: { readonly forceChunked?: boolean },
): WikiPageContent {
  const normalized = normalizeBundlePath(pagePath);
  const meta = loaded.index.pages[normalized];
  const rawContent = loaded.files.get(normalized);
  if (!meta || rawContent === undefined) {
    throw new Error(`Wiki page not found: ${pagePath}`);
  }
  const bodyContent = stripYamlFrontmatter(rawContent);
  const byteLength = encoder.encode(rawContent).byteLength;
  const shouldChunk =
    options?.forceChunked === true || byteLength > WIKI_INLINE_PAGE_LIMIT_BYTES;

  if (shouldChunk) {
    const { meta: chunkMeta } = chunkTextToBase64Parts(
      rawContent,
      DEFAULT_CHUNK_BYTES,
    );
    return {
      path: meta.path,
      title: meta.title,
      rawContent: "",
      bodyContent: "",
      frontmatter: meta.frontmatter,
      headings: meta.headings,
      backlinks: meta.backlinks,
      prevPath: meta.prevPath,
      nextPath: meta.nextPath,
      group: meta.group,
      revision,
      chunked: true,
      contentMeta: chunkMeta,
    };
  }

  return {
    path: meta.path,
    title: meta.title,
    rawContent,
    bodyContent,
    frontmatter: meta.frontmatter,
    headings: meta.headings,
    backlinks: meta.backlinks,
    prevPath: meta.prevPath,
    nextPath: meta.nextPath,
    group: meta.group,
    revision,
    chunked: false,
  };
}

export function readPageChunk(
  loaded: LoadedWiki,
  pagePath: string,
  part: number,
): {
  readonly path: string;
  readonly part: number;
  readonly count: number;
  readonly totalBytes: number;
  readonly sha256: string;
  readonly dataBase64: string;
} {
  const normalized = normalizeBundlePath(pagePath);
  const rawContent = loaded.files.get(normalized);
  if (rawContent === undefined) {
    throw new Error(`Wiki page not found: ${pagePath}`);
  }
  const { meta, parts } = chunkTextToBase64Parts(
    rawContent,
    DEFAULT_CHUNK_BYTES,
  );
  if (!Number.isInteger(part) || part < 0 || part >= parts.length) {
    throw new Error(
      `Page chunk index ${String(part)} out of range (0..${String(parts.length - 1)}) for ${normalized}`,
    );
  }
  return {
    path: normalized,
    part,
    count: meta.count,
    totalBytes: meta.totalBytes,
    sha256: meta.sha256,
    dataBase64: parts[part]!,
  };
}

export function buildWikiModelFromLoaded(
  loaded: LoadedWiki,
  options: {
    readonly revision: number;
    readonly readOnly: boolean;
    readonly dirty: boolean;
    readonly activePage?: string;
  },
): WikiModel {
  const home = normalizeBundlePath(loaded.manifest.home);
  const targetPage =
    options.activePage && loaded.files.has(options.activePage)
      ? options.activePage
      : home;
  const initialPage = buildPageContent(loaded, targetPage, options.revision);

  return {
    snapshotKey: loaded.snapshotKey,
    mode: loaded.mode,
    title: loaded.manifest.title,
    description: loaded.manifest.description,
    home,
    entryPath: loaded.entryPath,
    rootCid: loaded.rootCid,
    revision: options.revision,
    nav: loaded.index.nav,
    pages: loaded.index.pages,
    orderedPaths: loaded.index.orderedPaths,
    readOnly: options.readOnly,
    dirty: options.dirty,
    initialPage,
  };
}

export async function loadWikiBundle(
  bundle: ViewerBundleReader,
  options: { readonly signal?: AbortSignal; readonly readOnly?: boolean } = {},
): Promise<WikiModel> {
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const readOptions = { signal };

  const entryPath = validateSafeBundlePath(bundle.manifest.entry, "entry");
  const hasRootWikiYaml = bundle.files.includes("wiki.yaml");
  const isMultiPageWiki =
    isYamlPath(entryPath) || entryPath === "wiki.yaml" || hasRootWikiYaml;

  // Strict rule: if a bundle declares wiki.yaml (as entry or root file),
  // parse and validate it strictly — NEVER fall back to single-doc mode on corrupt wiki.yaml.
  if (isMultiPageWiki) {
    const yamlPath = isYamlPath(entryPath) ? entryPath : "wiki.yaml";
    const yamlStream = await bundle.readFile(yamlPath, readOptions);
    const yamlBytes = await readViewerFile(
      yamlStream,
      MAX_MANIFEST_BYTES,
      signal,
    );
    signal.throwIfAborted();

    const contentType = isYamlPath(entryPath)
      ? bundle.type.contentType
      : "application/yaml";
    const rawManifest = parseData(yamlBytes, contentType);
    const manifest = parseWikiManifest(rawManifest);

    const mdFiles = new Map<string, string>();
    const pathsToRead = new Set<string>();
    for (const file of bundle.files) {
      if (file === yamlPath || file.startsWith(".")) continue;
      if (isMarkdownPath(file)) {
        pathsToRead.add(validateSafeBundlePath(file, "page"));
      }
    }
    const homeNorm = validateSafeBundlePath(manifest.home, "home");
    if (bundle.files.includes(homeNorm)) {
      pathsToRead.add(homeNorm);
    }
    for (const group of manifest.nav) {
      for (const item of group.items) {
        const itemNorm = validateSafeBundlePath(item.path, "nav item");
        if (bundle.files.includes(itemNorm)) {
          pathsToRead.add(itemNorm);
        }
      }
    }

    for (const filePath of [...pathsToRead].sort((a, b) =>
      a.localeCompare(b),
    )) {
      signal.throwIfAborted();
      const stream = await bundle.readFile(filePath, readOptions);
      const bytes = await readViewerFile(stream, WIKI_MAX_PAGE_BYTES, signal);
      mdFiles.set(filePath, decodeUtf8Strict(bytes, filePath));
    }

    validateManifestInvariants(manifest, mdFiles);

    const loaded = storeLoadedWiki({
      mode: "wiki",
      entryPath: yamlPath,
      typePath: bundle.manifest.type,
      manifest,
      files: mdFiles,
      rootCid: bundle.cid,
    });
    return buildWikiModelFromLoaded(loaded, {
      revision: 0,
      readOnly: options.readOnly ?? false,
      dirty: false,
    });
  }

  // Single-document Markdown mode
  if (
    !isMarkdownPath(entryPath) &&
    !isMarkdownContentType(bundle.type.contentType)
  ) {
    throw new Error(
      `Unsupported entry file "${entryPath}": expected wiki.yaml, a Markdown (.md/.markdown) document, or a text/markdown bundle.`,
    );
  }

  const entryStream = await bundle.readFile(entryPath, readOptions);
  const entryBytes = await readViewerFile(
    entryStream,
    WIKI_MAX_PAGE_BYTES,
    signal,
  );
  signal.throwIfAborted();
  const rawMarkdown = decodeUtf8Strict(entryBytes, entryPath);
  const title = deriveSingleDocTitle(
    entryPath,
    rawMarkdown,
    bundle.manifest.title,
  );
  const description = bundle.manifest.description;

  const manifest: WikiManifest = {
    title,
    description,
    home: entryPath,
    nav: [{ group: "Document", items: [{ path: entryPath, title }] }],
  };
  const mdFiles = new Map<string, string>([[entryPath, rawMarkdown]]);
  const loaded = storeLoadedWiki({
    mode: "single",
    entryPath,
    typePath: bundle.manifest.type,
    manifest,
    files: mdFiles,
    rootCid: bundle.cid,
  });

  return buildWikiModelFromLoaded(loaded, {
    revision: 0,
    readOnly: options.readOnly ?? false,
    dirty: false,
  });
}

export function updateLoadedWikiPage(
  model: Readonly<WikiModel>,
  pagePath: string,
  newContent: string,
): WikiModel {
  const loaded = getLoadedWiki(model);
  const normalized = validateSafeBundlePath(pagePath, "page");
  const reservedPaths = [
    loaded.typePath,
    ".bundle.yaml",
    "ipab.yaml",
    ...(loaded.mode === "wiki" ? [loaded.entryPath] : []),
  ];
  if (reservedPaths.some((reserved) => pathsConflict(normalized, reserved))) {
    throw new Error(
      `Cannot edit Wiki or Bundle metadata as a page: ${normalized}`,
    );
  }
  if (!loaded.files.has(normalized)) {
    throw new Error(`Wiki page not found: ${pagePath}`);
  }
  const bytes = encoder.encode(newContent);
  if (bytes.byteLength > WIKI_MAX_PAGE_BYTES) {
    throw new Error(
      `Page ${normalized} exceeds maximum size of ${String(WIKI_MAX_PAGE_BYTES)} bytes`,
    );
  }
  if (decodeUtf8Strict(bytes, normalized) !== newContent) {
    throw new Error(`Wiki page must contain valid Unicode: ${normalized}`);
  }

  const nextFiles = new Map(loaded.files);
  nextFiles.set(normalized, newContent);

  let nextManifest = loaded.manifest;
  if (loaded.mode === "single") {
    const nextTitle = deriveSingleDocTitle(
      normalized,
      newContent,
      loaded.manifest.title,
    );
    nextManifest = {
      ...loaded.manifest,
      title: nextTitle,
      nav: [
        { group: "Document", items: [{ path: normalized, title: nextTitle }] },
      ],
    };
  }

  const nextLoaded = storeLoadedWiki({
    mode: loaded.mode,
    entryPath: loaded.entryPath,
    typePath: loaded.typePath,
    manifest: nextManifest,
    files: nextFiles,
    rootCid: loaded.rootCid,
  });

  return buildWikiModelFromLoaded(nextLoaded, {
    revision: model.revision + 1,
    readOnly: model.readOnly,
    dirty: true,
    activePage: normalized,
  });
}

export async function saveWikiBundle(
  model: Readonly<WikiModel>,
  { bundle, signal }: EditableSaveContext,
): Promise<EditableFilePatch> {
  signal?.throwIfAborted();
  const loaded = getLoadedWiki(model);
  const files: Record<string, Uint8Array> = {};
  for (const [pagePath, content] of loaded.files.entries()) {
    signal?.throwIfAborted();
    const stream = await bundle.readFile(pagePath, signal ? { signal } : {});
    const original = await readViewerFile(stream, WIKI_MAX_PAGE_BYTES, signal);
    if (decodeUtf8Strict(original, pagePath) !== content) {
      files[pagePath] = encoder.encode(content);
    }
  }
  // Single-doc mode NEVER writes wiki.yaml into the bundle.
  return files;
}
