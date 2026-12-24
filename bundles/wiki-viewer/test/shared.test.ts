import { describe, expect, it } from "vitest";
import {
  chunkTextToBase64Parts,
  decodeBase64ToBytes,
  decodeUtf8Chunks,
  encodeBytesToBase64,
  sha256Hex,
} from "../src/shared/chunking.js";
import { isWikiModel, type WikiModel } from "../src/shared/model.js";
import {
  canGoBack,
  canGoForward,
  createNavHistory,
  nextHistoryEntry,
  previousHistoryEntry,
  pushNavHistory,
  stepNavHistory,
} from "../src/shared/nav-history.js";
import {
  sanitizeWikiImageSrc,
  sanitizeWikiLink,
  wikiUrlTransform,
} from "../src/shared/sanitize.js";
import {
  buildWikiIndex,
  createHeadingSlugger,
  extractHeadings,
  extractMarkdownLinks,
  headingBaseSlug,
  normalizeBundlePath,
  parseFrontmatter,
  resolveWikiLink,
  searchWikiPages,
  stripYamlFrontmatter,
} from "../src/shared/wiki-index.js";
import {
  citationPage,
  isWikiCitationValid,
  wikiTarget,
} from "../src/web/citations.js";

describe("shared/model", { tags: ["unit"] }, () => {
  it("validates WikiModel with isWikiModel", () => {
    const valid: WikiModel = {
      mode: "single",
      title: "Doc",
      description: "",
      home: "README.md",
      entryPath: "README.md",
      rootCid: null,
      revision: 0,
      nav: [],
      pages: {
        "README.md": {
          path: "README.md",
          title: "Doc",
          summary: "Hello",
          group: null,
          headings: [],
          tags: [],
          outgoingLinks: [],
          backlinks: [],
          prevPath: null,
          nextPath: null,
          frontmatter: {},
          wordCount: 1,
          lineCount: 1,
        },
      },
      orderedPaths: ["README.md"],
      readOnly: true,
      dirty: false,
    };
    expect(isWikiModel(valid)).toBe(true);
    expect(isWikiModel(null)).toBe(false);
    expect(isWikiModel({ mode: "invalid" })).toBe(false);
  });
});

describe("shared/chunking", { tags: ["unit"] }, () => {
  it("round-trips UTF-8 text including multibyte characters across chunks", () => {
    const text = "# 标题\n" + "你好世界🚀abcdef\n".repeat(400);
    const { parts, meta } = chunkTextToBase64Parts(text, 256);
    expect(parts.length).toBeGreaterThan(2);
    expect(meta.count).toBe(parts.length);
    expect(meta.totalBytes).toBe(new TextEncoder().encode(text).byteLength);
    expect(meta.sha256).toBe(sha256Hex(new TextEncoder().encode(text)));
    expect(decodeUtf8Chunks(parts)).toBe(text);
  });

  it("handles empty string and base64 helpers", () => {
    const { parts, meta } = chunkTextToBase64Parts("", 128);
    expect(parts).toEqual([""]);
    expect(meta.count).toBe(1);
    expect(meta.totalBytes).toBe(0);
    expect(decodeUtf8Chunks(parts)).toBe("");

    const bytes = new Uint8Array([0, 1, 2, 255]);
    expect(decodeBase64ToBytes(encodeBytesToBase64(bytes))).toEqual(bytes);
    expect(decodeUtf8Chunks(parts, meta.sha256)).toBe("");
    expect(() => decodeUtf8Chunks(parts, "0".repeat(64))).toThrow(
      /SHA-256 mismatch/i,
    );
  });
});

describe("shared/nav-history", { tags: ["unit"] }, () => {
  it("supports push, back, forward, deduplication, and branch truncation", () => {
    let state = createNavHistory("index.md");
    expect(canGoBack(state)).toBe(false);
    expect(canGoForward(state)).toBe(false);
    expect(previousHistoryEntry(state)).toBeNull();
    expect(nextHistoryEntry(state)).toBeNull();

    // Duplicate consecutive push is a no-op
    state = pushNavHistory(state, { path: "index.md", currentScrollTop: 0 });
    expect(state.entries).toHaveLength(1);

    state = pushNavHistory(state, {
      path: "guide.md",
      fragment: "setup",
      currentScrollTop: 120,
    });
    expect(canGoBack(state)).toBe(true);
    expect(canGoForward(state)).toBe(false);
    expect(previousHistoryEntry(state)?.path).toBe("index.md");
    expect(previousHistoryEntry(state)?.scrollTop).toBe(120);

    // Step back
    const back = stepNavHistory(state, -1, 45);
    expect(back.entry?.path).toBe("index.md");
    expect(canGoBack(back.state)).toBe(false);
    expect(canGoForward(back.state)).toBe(true);
    expect(nextHistoryEntry(back.state)?.path).toBe("guide.md");
    expect(nextHistoryEntry(back.state)?.scrollTop).toBe(45);

    // Out-of-bounds step returns null entry
    const oob = stepNavHistory(back.state, -1, 0);
    expect(oob.entry).toBeNull();

    // Pushing from middle truncates forward branch
    const branched = pushNavHistory(back.state, {
      path: "api.md",
      currentScrollTop: 10,
    });
    expect(branched.entries.map((e) => e.path)).toEqual(["index.md", "api.md"]);
    expect(canGoForward(branched)).toBe(false);
  });

  it("trims history when exceeding max entries", () => {
    let state = createNavHistory("p0.md");
    for (let i = 1; i <= 120; i += 1) {
      state = pushNavHistory(state, {
        path: `p${String(i)}.md`,
        currentScrollTop: 0,
      });
    }
    expect(state.entries.length).toBeLessThanOrEqual(100);
    expect(state.index).toBe(state.entries.length - 1);
  });

  it("handles empty initialPath and empty push", () => {
    const empty = createNavHistory("");
    expect(empty).toEqual({ entries: [], index: -1 });
    expect(pushNavHistory(empty, { path: "", currentScrollTop: 0 })).toBe(
      empty,
    );
    const pushed = pushNavHistory(empty, {
      path: "home.md",
      fragment: "top",
      currentScrollTop: 0,
    });
    expect(pushed.entries).toEqual([
      { path: "home.md", scrollTop: 0, fragment: "top" },
    ]);
    const pushedNoFrag = pushNavHistory(empty, {
      path: "home.md",
      currentScrollTop: 0,
    });
    expect(pushedNoFrag.entries).toEqual([{ path: "home.md", scrollTop: 0 }]);
  });
});

describe("shared/sanitize", { tags: ["unit"] }, () => {
  const known = new Set(["index.md", "docs/guide.md", "docs/api.md"]);

  it("classifies internal, anchor, external, and blocked links", () => {
    expect(sanitizeWikiLink(undefined, "index.md", known)).toEqual({
      kind: "blocked",
      reason: "empty_href",
    });
    expect(sanitizeWikiLink("  #intro ", "index.md", known)).toEqual({
      kind: "anchor",
      fragment: "intro",
    });
    expect(
      sanitizeWikiLink("docs/guide.md#install", "index.md", known),
    ).toEqual({
      kind: "internal",
      path: "docs/guide.md",
      fragment: "install",
    });
    expect(sanitizeWikiLink("./api.md", "docs/guide.md", known)).toEqual({
      kind: "internal",
      path: "docs/api.md",
    });
    expect(sanitizeWikiLink("../index.md", "docs/guide.md", known)).toEqual({
      kind: "internal",
      path: "index.md",
    });
    expect(
      sanitizeWikiLink("https://example.com/a", "index.md", known),
    ).toEqual({
      kind: "external",
      href: "https://example.com/a",
    });
    expect(
      sanitizeWikiLink("mailto:dev@example.com", "index.md", known),
    ).toEqual({
      kind: "external",
      href: "mailto:dev@example.com",
    });
    expect(
      sanitizeWikiLink("javascript:alert(1)", "index.md", known).kind,
    ).toBe("blocked");
    expect(
      sanitizeWikiLink("data:text/html,<script>", "index.md", known).kind,
    ).toBe("blocked");
    expect(sanitizeWikiLink("vbscript:msgbox(1)", "index.md", known).kind).toBe(
      "blocked",
    );
    expect(sanitizeWikiLink("missing.md", "index.md", known).kind).toBe(
      "blocked",
    );
    expect(sanitizeWikiLink("   ", "index.md", known)).toEqual({
      kind: "blocked",
      reason: "empty_href",
    });
    expect(sanitizeWikiLink("//evil.example/x", "index.md", known)).toEqual({
      kind: "blocked",
      reason: "unsafe_path",
    });
    expect(sanitizeWikiLink("1invalid:foo", "index.md", known).kind).toBe(
      "blocked",
    );
    expect(sanitizeWikiLink("dir/file:name.md", "index.md", known).kind).toBe(
      "blocked",
    );
    expect(sanitizeWikiLink("../outside.md#sec", "index.md", known)).toEqual({
      kind: "blocked",
      reason: "out_of_root_path",
    });
    expect(sanitizeWikiLink("/abs/path.md", "index.md", known)).toEqual({
      kind: "blocked",
      reason: "out_of_root_path",
    });
    expect(sanitizeWikiLink("%E0%A4%A:bad", "index.md", known).kind).toBe(
      "blocked",
    );
  });

  it("sanitizes image sources and wikiUrlTransform", () => {
    expect(sanitizeWikiImageSrc(undefined)).toEqual({
      safe: false,
      reason: "empty_src",
    });
    expect(sanitizeWikiImageSrc("   ")).toEqual({
      safe: false,
      reason: "unsafe_src",
    });
    expect(sanitizeWikiImageSrc("https://example.com/pixel.png")).toEqual({
      safe: true,
      src: "https://example.com/pixel.png",
    });
    expect(sanitizeWikiImageSrc("http://example.com/pixel.png")).toEqual({
      safe: true,
      src: "http://example.com/pixel.png",
    });
    expect(sanitizeWikiImageSrc("assets/./sub/../logo.png")).toEqual({
      safe: true,
      src: "assets/./sub/../logo.png",
    });
    expect(sanitizeWikiImageSrc("javascript:alert(1)").safe).toBe(false);
    expect(sanitizeWikiImageSrc("../escape.png").safe).toBe(false);

    expect(wikiUrlTransform("")).toBe("");
    expect(wikiUrlTransform("//evil.example")).toBe("");
    expect(wikiUrlTransform("https://example.com")).toBe("https://example.com");
    expect(wikiUrlTransform("javascript:alert(1)")).toBe("");
    expect(wikiUrlTransform("#sec")).toBe("#sec");
    expect(wikiUrlTransform("docs/guide.md")).toBe("docs/guide.md");
  });
});

describe("shared/wiki-index", { tags: ["unit"] }, () => {
  it("normalizes bundle paths", () => {
    expect(normalizeBundlePath("./docs//guide.md")).toBe("docs/guide.md");
    expect(normalizeBundlePath("/docs\\api.md")).toBe("docs/api.md");
    expect(normalizeBundlePath("docs/sub/../api.md")).toBe("docs/api.md");
    expect(normalizeBundlePath("../secret.md")).toBe("");
  });

  it("parses YAML frontmatter including lists and scalar strings", () => {
    const raw = [
      "---",
      "title: My Guide",
      "description: Short summary",
      "tags: [P0, architecture]",
      "draft: false",
      "order: 2",
      "---",
      "# Ignored H1",
      "Body paragraph.",
    ].join("\n");
    const parsed = parseFrontmatter(raw);
    expect(parsed.frontmatter.title).toBe("My Guide");
    expect(parsed.frontmatter.tags).toEqual(["P0", "architecture"]);
    expect(parsed.frontmatter.draft).toBe("false");
    expect(parsed.frontmatter.order).toBe("2");
    expect(parsed.body).toContain("Body paragraph.");
    expect(stripYamlFrontmatter(raw)).toBe(parsed.body);

    const noFm = "# Plain\nHello";
    expect(parseFrontmatter(noFm)).toEqual({ frontmatter: {}, body: noFm });
    const unclosed = "---\ntitle: Oops\n# Body";
    expect(parseFrontmatter(unclosed)).toEqual({
      frontmatter: {},
      body: unclosed,
    });
    const badClose = "---\ntitle: Oops\n---extra\n# Body";
    expect(parseFrontmatter(badClose)).toEqual({
      frontmatter: {},
      body: badClose,
    });
    const commentsFm = "---\n# comment\nno-colon\n: emptykey\ntags: a, b\n---";
    expect(parseFrontmatter(commentsFm).frontmatter.tags).toBe("a, b");
  });

  it("extracts headings with deduplicated slugs and ignores fenced code", () => {
    const md = [
      "# Overview",
      "```md",
      "## Fake Heading",
      "~~~",
      "```",
      "~~~",
      "## Tilde Fake",
      "~~~",
      "## Setup",
      "### Setup",
      "## 中文 标题!",
    ].join("\n");
    const headings = extractHeadings(md);
    expect(headings).toEqual([
      { depth: 1, text: "Overview", slug: "overview" },
      { depth: 2, text: "Setup", slug: "setup" },
      { depth: 3, text: "Setup", slug: "setup-1" },
      { depth: 2, text: "中文 标题!", slug: "中文-标题" },
    ]);

    const slugger = createHeadingSlugger();
    expect(slugger("API")).toBe("api");
    expect(slugger("API")).toBe("api-1");
    expect(headingBaseSlug("!!!")).toBe("section");
  });

  it("extracts markdown links, resolves wiki links, builds index, and searches", () => {
    const longSummary = "A".repeat(200);
    const pages = new Map<string, string>([
      [
        "index.md",
        `---\ntitle: Home\ntags: [core]\n---\n# Home\n${longSummary}\nSee [Guide](docs/guide.md#install), [NoExt](/docs/guide), [Anchor](#top), and [Ext](https://example.com).\n\`\`\`\n[fenced](docs/guide.md)\n\`\`\``,
      ],
      [
        "docs/guide.md",
        "---\ntags: alpha, beta\n---\n# Setup Guide\n## Install\nRun `pnpm install` to begin.",
      ],
      ["orphan.md", "Orphan body without heading."],
    ]);
    expect(extractMarkdownLinks(pages.get("index.md") ?? "")).toContain(
      "docs/guide.md#install",
    );
    const knownSet = new Set(pages.keys());
    expect(
      resolveWikiLink("index.md", "docs/guide.md#install", knownSet),
    ).toEqual({
      path: "docs/guide.md",
      anchor: "install",
    });
    expect(
      resolveWikiLink("index.md", "/docs/guide#install", knownSet),
    ).toEqual({
      path: "docs/guide.md",
      anchor: "install",
    });
    expect(resolveWikiLink("index.md", "/docs/guide", knownSet)).toEqual({
      path: "docs/guide.md",
    });
    expect(resolveWikiLink("index.md", "#only-anchor", knownSet)).toBeNull();
    expect(
      resolveWikiLink("index.md", "https://example.com", knownSet),
    ).toBeNull();
    expect(resolveWikiLink("index.md", "../outside.md", knownSet)).toBeNull();
    expect(resolveWikiLink("index.md", "missing.md", knownSet)).toBeNull();
    expect(normalizeBundlePath("")).toBe("");

    const index = buildWikiIndex(
      {
        title: "Demo Wiki",
        description: "",
        home: "index.md",
        nav: [
          {
            group: "Start",
            items: [
              { path: "index.md" },
              { path: "docs/guide.md", title: "Explicit Guide" },
              { path: "nonexistent.md" },
            ],
          },
        ],
      },
      pages,
    );
    expect(index.orderedPaths).toEqual([
      "index.md",
      "docs/guide.md",
      "orphan.md",
    ]);
    expect(index.pages["orphan.md"]?.title).toBe("orphan");
    expect(index.pages["index.md"]?.summary.endsWith("...")).toBe(true);
    expect(index.pages["docs/guide.md"]?.tags).toEqual(["alpha", "beta"]);

    const hits = searchWikiPages(index, pages, "pnpm install", 10);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.path).toBe("docs/guide.md");
    expect(hits[0]?.snippet).toContain("pnpm install");
    expect(searchWikiPages(index, pages, "Explicit Guide", 10)[0]?.path).toBe(
      "docs/guide.md",
    );
    expect(searchWikiPages(index, pages, "Orphan", 10)[0]?.path).toBe(
      "orphan.md",
    );
    expect(searchWikiPages(index, pages, "   ", 10)).toEqual([]);

    // Exercise resolveWikiLink, string tags, empty page, backlink sorting, and long snippet ellipsis
    const known = new Set([
      "index.md",
      "docs/guide.md",
      "docs/api.md",
      "empty.md",
    ]);
    expect(resolveWikiLink("index.md", "", known)).toBeNull();
    expect(resolveWikiLink("index.md", "#sec", known)).toBeNull();
    expect(
      resolveWikiLink("index.md", "https://example.com", known),
    ).toBeNull();
    expect(resolveWikiLink("docs/guide.md", "/index.md#top", known)).toEqual({
      path: "index.md",
      anchor: "top",
    });
    expect(resolveWikiLink("docs/guide.md", "api#auth", known)).toEqual({
      path: "docs/api.md",
      anchor: "auth",
    });
    expect(
      resolveWikiLink("docs/guide.md", "../../escape.md", known),
    ).toBeNull();
    expect(resolveWikiLink("docs/guide.md", "nope.md", known)).toBeNull();

    const longPrefix = "a ".repeat(60);
    const longSuffix = "b ".repeat(80);
    const richFiles = new Map<string, string>([
      [
        "index.md",
        `---\ntags: "one, two"\n---\n# Home\n\n[API](docs/api.md) [Guide](docs/guide.md)\n${longPrefix}NEEDLE${longSuffix}\n`,
      ],
      [
        "docs/guide.md",
        "# TitleOnlyMatch\n\n[Home](../index.md) [API](api.md)\n",
      ],
      [
        "docs/api.md",
        "# API\n\n[Home](../index.md) [Guide](guide.md)\nNEEDLE\n",
      ],
      ["empty.md", ""],
    ]);
    const richIndex = buildWikiIndex(
      {
        title: "Rich",
        description: "",
        home: "index.md",
        nav: [
          {
            group: "Main",
            items: [
              { path: "index.md" },
              { path: "docs/guide.md" },
              { path: "docs/api.md" },
              { path: "empty.md" },
            ],
          },
        ],
      },
      richFiles,
    );
    expect(richIndex.pages["index.md"]?.tags).toEqual(["one", "two"]);
    expect(richIndex.pages["empty.md"]?.wordCount).toBe(0);
    expect(richIndex.pages["empty.md"]?.lineCount).toBe(0);
    expect(richIndex.pages["empty.md"]?.summary).toBe("");
    expect(richIndex.pages["index.md"]?.backlinks).toEqual([
      "docs/api.md",
      "docs/guide.md",
    ]);

    const needleHits = searchWikiPages(richIndex, richFiles, "NEEDLE", 10);
    expect(needleHits).toHaveLength(2);
    const indexHit = needleHits.find((h) => h.path === "index.md");
    expect(indexHit?.snippet.startsWith("...")).toBe(true);
    expect(indexHit?.snippet.endsWith("...")).toBe(true);
    const titleHit = searchWikiPages(
      richIndex,
      richFiles,
      "TitleOnlyMatch",
      10,
    );
    expect(titleHit).toHaveLength(1);
  });
});

describe("web/citations", { tags: ["unit"] }, () => {
  it("builds wiki target attributes and validates locators", () => {
    const attrs = wikiTarget("docs/guide.md", "heading", "install", "Install");
    expect(attrs["data-ipab-target"]).toBe(
      "wiki/docs%2Fguide.md/heading/install",
    );
    expect(attrs["data-ipab-label"]).toBe("Install");

    expect(citationPage("wiki/docs%2Fguide.md/heading/install")).toBe(
      "docs/guide.md",
    );
    expect(citationPage("wiki/index.md/page/index")).toBe("index.md");
    expect(citationPage("other:foo")).toBeNull();

    const model: WikiModel = {
      mode: "wiki",
      title: "Wiki",
      description: "",
      home: "index.md",
      entryPath: "index.md",
      rootCid: null,
      revision: 0,
      nav: [],
      pages: {
        "index.md": {
          path: "index.md",
          title: "Index",
          summary: "Intro",
          group: null,
          headings: [{ depth: 1, text: "Intro", slug: "intro" }],
          tags: [],
          outgoingLinks: [],
          backlinks: [],
          prevPath: null,
          nextPath: null,
          frontmatter: {},
          wordCount: 1,
          lineCount: 1,
        },
      },
      orderedPaths: ["index.md"],
      readOnly: false,
      dirty: false,
    };

    expect(isWikiCitationValid("wiki/index.md/heading/intro", model)).toBe(
      true,
    );
    expect(isWikiCitationValid("wiki/missing.md/heading/intro", model)).toBe(
      false,
    );
    expect(isWikiCitationValid("bad:locator", model)).toBe(false);
    expect(isWikiCitationValid("wiki/index.md/heading/intro", null)).toBe(
      false,
    );
  });
});
