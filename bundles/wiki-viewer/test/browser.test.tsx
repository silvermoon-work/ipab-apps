// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  McpAppHostContext,
  ViewerRuntime,
  ViewerSessionMeta,
  ViewerSessionState,
} from "@ipab/viewer-sdk/view";
import { chunkTextToBase64Parts } from "../src/shared/chunking.js";
import type { WikiModel, WikiPageContent } from "../src/shared/model.js";
import { WikiApp } from "../src/web/WikiApp.js";

let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    await Promise.resolve();
  });
  root = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createMockRuntime(
  initialModel: WikiModel,
  handlers: {
    hostContext?: McpAppHostContext;
    viewState?: unknown;
    query?: (
      name: string,
      args?: Record<string, unknown>,
    ) => Promise<{
      isError?: boolean;
      structuredContent?: unknown;
      content: { type: "text"; text: string }[];
    }>;
  } = {},
) {
  let state: ViewerSessionState<WikiModel> = {
    model: initialModel,
    meta: {
      bundleCid: initialModel.rootCid,
      confirmedCid: initialModel.rootCid,
      revision: initialModel.revision,
      readOnly: initialModel.readOnly,
      viewState: handlers.viewState ?? null,
      viewStateSeq: 0,
      citations: null,
    } as unknown as ViewerSessionMeta,
  };
  let hostContext: McpAppHostContext = handlers.hostContext ?? {
    theme: "light",
  };
  const stateListeners = new Set<(s: ViewerSessionState<WikiModel>) => void>();
  const ctxListeners = new Set<(c: McpAppHostContext) => void>();
  const setViewStateMock = vi.fn().mockResolvedValue(undefined);

  const runtime = {
    get current() {
      return state;
    },
    get state() {
      return state;
    },
    get hostContext() {
      return hostContext;
    },
    subscribe(listener: (s: ViewerSessionState<WikiModel>) => void) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    subscribeHostContext(listener: (c: McpAppHostContext) => void) {
      ctxListeners.add(listener);
      return () => {
        ctxListeners.delete(listener);
      };
    },
    async query(name: string, args?: Record<string, unknown>) {
      if (handlers.query) {
        return handlers.query(name, args);
      }
      return {
        content: [{ type: "text" as const, text: JSON.stringify(state) }],
        structuredContent: state,
      };
    },
    setViewState: setViewStateMock,
    setCitations: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue(undefined),
  } as unknown as ViewerRuntime<WikiModel>;

  return {
    runtime,
    setViewStateMock,
    emitState(nextModel: WikiModel) {
      state = {
        ...state,
        model: nextModel,
        meta: {
          ...state.meta,
          revision: nextModel.revision,
          readOnly: nextModel.readOnly,
        } as unknown as ViewerSessionMeta,
      };
      for (const listener of stateListeners) {
        listener(state);
      }
    },
    emitHostContext(nextCtx: McpAppHostContext) {
      hostContext = nextCtx;
      for (const listener of ctxListeners) {
        listener(nextCtx);
      }
    },
  };
}

const singleModel: WikiModel = {
  mode: "single",
  title: "Standalone Doc",
  description: "Single markdown file",
  home: "README.md",
  entryPath: "README.md",
  rootCid: "bafy123",
  revision: 0,
  nav: [],
  pages: {
    "README.md": {
      path: "README.md",
      title: "Standalone Doc",
      summary: "Hello world",
      group: null,
      headings: [
        { depth: 1, text: "Standalone Doc", slug: "standalone-doc" },
        { depth: 2, text: "Usage", slug: "usage" },
      ],
      tags: ["P0", "docs"],
      outgoingLinks: [],
      backlinks: [],
      prevPath: null,
      nextPath: null,
      frontmatter: {},
      wordCount: 12,
      lineCount: 6,
    },
  },
  orderedPaths: ["README.md"],
  readOnly: false,
  dirty: false,
  initialPage: {
    path: "README.md",
    title: "Standalone Doc",
    rawContent:
      "# Standalone Doc\n\n## Usage\nHello [Example](https://example.com) and [Bad](javascript:alert(1)).\n\n![ok](https://example.com/ok.png)\n![blocked](javascript:alert(1))\n",
    bodyContent:
      "# Standalone Doc\n\n## Usage\nHello [Example](https://example.com) and [Bad](javascript:alert(1)).\n\n![ok](https://example.com/ok.png)\n![blocked](javascript:alert(1))\n",
    frontmatter: {},
    headings: [
      { depth: 1, text: "Standalone Doc", slug: "standalone-doc" },
      { depth: 2, text: "Usage", slug: "usage" },
    ],
    backlinks: [],
    prevPath: null,
    nextPath: null,
    group: null,
    revision: 0,
    chunked: false,
  },
};

const wikiModel: WikiModel = {
  mode: "wiki",
  title: "Project Wiki",
  description: "Multi-page docs",
  home: "index.md",
  entryPath: "index.md",
  rootCid: "bafywiki",
  revision: 0,
  nav: [
    {
      group: "Guides",
      items: [
        { path: "index.md", title: "Home" },
        { path: "docs/guide.md", title: "Setup Guide" },
      ],
    },
  ],
  pages: {
    "index.md": {
      path: "index.md",
      title: "Home",
      summary: "Home page",
      group: "Guides",
      headings: [{ depth: 1, text: "Home", slug: "home" }],
      tags: [],
      outgoingLinks: ["docs/guide.md"],
      backlinks: [],
      prevPath: null,
      nextPath: "docs/guide.md",
      frontmatter: {},
      wordCount: 8,
      lineCount: 2,
    },
    "docs/guide.md": {
      path: "docs/guide.md",
      title: "Setup Guide",
      summary: "Setup guide",
      group: "Guides",
      headings: [{ depth: 1, text: "Setup Guide", slug: "setup-guide" }],
      tags: ["P1"],
      outgoingLinks: [],
      backlinks: ["index.md"],
      prevPath: "index.md",
      nextPath: null,
      frontmatter: {},
      wordCount: 10,
      lineCount: 3,
    },
  },
  orderedPaths: ["index.md", "docs/guide.md"],
  readOnly: false,
  dirty: false,
  initialPage: {
    path: "index.md",
    title: "Home",
    rawContent: "# Home\nGo to [Setup Guide](docs/guide.md) or [Top](#home).\n",
    bodyContent:
      "# Home\nGo to [Setup Guide](docs/guide.md) or [Top](#home).\n",
    frontmatter: {},
    headings: [{ depth: 1, text: "Home", slug: "home" }],
    backlinks: [],
    prevPath: null,
    nextPath: "docs/guide.md",
    group: "Guides",
    revision: 0,
    chunked: false,
  },
};

describe("web/WikiApp", { tags: ["unit"] }, () => {
  it("renders single-doc Markdown mode without sidebar, sanitizes links/images, and supports edit + save", async () => {
    const queryCalls: string[] = [];
    const mock = createMockRuntime(singleModel, {
      query(name) {
        queryCalls.push(name);
        if (name === "update_page") {
          return Promise.resolve({
            content: [{ type: "text", text: '{"ok":true}' }],
            structuredContent: { ok: true },
          });
        }
        if (name === "save") {
          return Promise.resolve({
            content: [{ type: "text", text: '{"status":"saved"}' }],
            structuredContent: {
              status: "saved",
              bundleCid: "bafybeisavedcheckpoint123456",
              revision: 1,
            },
          });
        }
        if (name === "read_page") {
          return Promise.resolve({
            content: [{ type: "text", text: "{}" }],
            structuredContent: {
              ...singleModel.initialPage!,
              revision: 1,
            },
          });
        }
        return Promise.resolve({
          content: [{ type: "text", text: "{}" }],
          structuredContent: {
            model: {
              ...singleModel,
              dirty: name === "session_state" && !queryCalls.includes("save"),
              revision: 1,
              initialPage: singleModel.initialPage
                ? { ...singleModel.initialPage, revision: 1 }
                : null,
            },
          },
        });
      },
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(createElement(WikiApp, { runtime: mock.runtime }));
      await Promise.resolve();
    });

    // Single-doc mode omits sidebar
    expect(host.querySelector(".wiki-sidebar")).toBeNull();
    expect(host.textContent).toContain("Standalone Doc");
    expect(host.querySelector(".wiki-external-link")?.getAttribute("rel")).toBe(
      "noopener noreferrer",
    );
    expect(host.querySelector(".wiki-blocked-link")?.textContent).toBe("Bad");
    expect(host.querySelector("img")?.getAttribute("src")).toContain(
      "https://example.com/ok.png",
    );
    expect(host.querySelector(".wiki-blocked-image")?.textContent).toContain(
      "[blocked]",
    );

    // Theme toggle
    const themeBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.includes("theme"),
    );
    act(() => {
      themeBtn?.click();
    });
    expect(host.querySelector(".wiki-shell")?.getAttribute("data-theme")).toBe(
      "dark",
    );

    // Enter edit mode, apply edit, and save
    const editBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Edit",
    );
    expect(editBtn).toBeDefined();
    act(() => {
      editBtn?.click();
    });
    const textarea = host.querySelector("textarea");
    expect(textarea).not.toBeNull();

    const applyBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Apply",
    );
    await act(async () => {
      applyBtn?.click();
      await Promise.resolve();
    });
    expect(queryCalls).toContain("update_page");

    act(() => {
      mock.emitState({
        ...singleModel,
        revision: 1,
        dirty: true,
        ...(singleModel.initialPage
          ? { initialPage: { ...singleModel.initialPage, revision: 1 } }
          : {}),
      });
    });

    const saveBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Save",
    );
    await act(async () => {
      saveBtn?.click();
      await Promise.resolve();
    });
    expect(queryCalls).toContain("save");
  });

  it("renders multi-page Wiki mode with sidebar, chunked page reassembly, navigation history, and search", async () => {
    const guideRaw = "# Setup Guide\n\nChunked body content here.\n";
    const { parts, meta } = chunkTextToBase64Parts(guideRaw, 16);

    const mock = createMockRuntime(wikiModel, {
      query(name, args) {
        if (name === "read_page") {
          const descriptor: WikiPageContent = {
            path: "docs/guide.md",
            title: "Setup Guide",
            rawContent: "",
            bodyContent: "",
            frontmatter: {},
            headings: [{ depth: 1, text: "Setup Guide", slug: "setup-guide" }],
            backlinks: [],
            prevPath: null,
            nextPath: null,
            group: "Docs",
            revision: 0,
            chunked: true,
            contentMeta: meta,
          };
          return Promise.resolve({
            content: [{ type: "text", text: JSON.stringify(descriptor) }],
            structuredContent: descriptor,
          });
        }
        if (name === "read_page_chunk") {
          const part = Number(args?.part ?? 0);
          return Promise.resolve({
            content: [{ type: "text", text: "{}" }],
            structuredContent: {
              path: "docs/guide.md",
              part,
              count: parts.length,
              dataBase64: parts[part] ?? "",
            },
          });
        }
        if (name === "search_wiki") {
          return Promise.resolve({
            content: [{ type: "text", text: "{}" }],
            structuredContent: {
              query: typeof args?.query === "string" ? args.query : "",
              total: 1,
              hits: [
                {
                  path: "docs/guide.md",
                  title: "Setup Guide",
                  snippet: "Chunked body content here.",
                  score: 10,
                },
              ],
            },
          });
        }
        return Promise.resolve({
          content: [{ type: "text", text: "{}" }],
          structuredContent: { model: wikiModel },
        });
      },
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(createElement(WikiApp, { runtime: mock.runtime }));
      await Promise.resolve();
    });

    expect(host.querySelector(".wiki-sidebar")).not.toBeNull();
    expect(host.textContent).toContain("Guides");

    // Click internal link to docs/guide.md (triggers chunked read_page + read_page_chunk)
    const internalLink = host.querySelector<HTMLAnchorElement>(
      ".wiki-internal-link",
    );
    expect(internalLink).not.toBeNull();
    await act(async () => {
      internalLink?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(host.textContent).toContain("Chunked body content here.");

    // Back button returns to index.md
    const backBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "Back",
    );
    await act(async () => {
      backBtn?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Go to");

    // Forward button returns to docs/guide.md
    const fwdBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "Forward",
    );
    await act(async () => {
      fwdBtn?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Chunked body content here.");

    // Backlinks section navigates back to index.md
    const backlinkBtn = host.querySelector<HTMLButtonElement>(
      ".wiki-backlinks button",
    );
    expect(backlinkBtn).not.toBeNull();
    await act(async () => {
      backlinkBtn?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Go to");

    // Pager next button navigates to docs/guide.md, then prev returns to index.md
    const pagerNext = Array.from(host.querySelectorAll(".wiki-pager-btn")).find(
      (b) => b.textContent.includes("Setup Guide"),
    ) as HTMLButtonElement | undefined;
    expect(pagerNext).toBeDefined();
    await act(async () => {
      pagerNext?.click();
      await Promise.resolve();
    });
    const pagerPrev = Array.from(host.querySelectorAll(".wiki-pager-btn")).find(
      (b) => b.textContent.includes("Home"),
    ) as HTMLButtonElement | undefined;
    expect(pagerPrev).toBeDefined();
    await act(async () => {
      pagerPrev?.click();
      await Promise.resolve();
    });

    // Sidebar toggle hides and shows sidebar
    const sidebarBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "Toggle sidebar",
    );
    act(() => {
      sidebarBtn?.click();
    });
    expect(host.querySelector(".wiki-sidebar")).toBeNull();
    act(() => {
      sidebarBtn?.click();
    });
    expect(host.querySelector(".wiki-sidebar")).not.toBeNull();

    // Search input debounced query, hit click, and clear
    const searchInput =
      host.querySelector<HTMLInputElement>(".wiki-search-input")!;
    expect(searchInput).not.toBeNull();
    const inputDesc = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    );
    await act(async () => {
      inputDesc?.set?.call(searchInput, "Chunked");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(host.querySelector(".wiki-search-results")).not.toBeNull();
    const hitBtn = host.querySelector<HTMLButtonElement>(".wiki-search-hit");
    expect(hitBtn).not.toBeNull();
    await act(async () => {
      hitBtn?.click();
      await Promise.resolve();
    });
    expect(host.querySelector(".wiki-search-results")).toBeNull();
    expect(host.textContent).toContain("Chunked body content here.");

    // Anchor link and TOC link trigger scrollIntoView
    const scrollIntoView = vi.fn();
    vi.stubGlobal("CSS", { escape: (s: string) => s });
    const tocLink = host.querySelector<HTMLAnchorElement>(".wiki-toc-list a");
    const h1 = host.querySelector("h1");
    if (h1) h1.scrollIntoView = scrollIntoView;
    await act(async () => {
      tocLink?.click();
      await Promise.resolve();
    });
    expect(scrollIntoView).toHaveBeenCalled();

    // Host context theme switch + navigationRequest
    await act(async () => {
      mock.emitHostContext({ theme: "dark" });
      mock.emitState({
        ...wikiModel,
        navigationRequest: { seq: 1, path: "index.md", anchor: "home" },
      });
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(host.querySelector(".wiki-shell")?.getAttribute("data-theme")).toBe(
      "dark",
    );
  });

  it("handles headings h1-h6, tag badge variants, error states, search empty/error, and edit/save failures", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("CSS", { escape: (s: string) => s });

    const richModel: WikiModel = {
      ...singleModel,
      pages: {
        "README.md": {
          ...singleModel.pages["README.md"]!,
          tags: ["P0", "P1", "P2", "P3", "custom"],
          headings: [
            { depth: 1, text: "H1", slug: "h1" },
            { depth: 2, text: "H2", slug: "h2" },
          ],
        },
        "other.md": {
          ...singleModel.pages["README.md"]!,
          path: "other.md",
          title: "Other",
        },
      },
      orderedPaths: ["README.md", "other.md"],
      dirty: true,
      initialPage: {
        ...singleModel.initialPage!,
        bodyContent: [
          "# H1 **bold**",
          "## H2",
          "## H2",
          "### H3",
          "#### H4",
          "##### H5",
          "###### H6",
          "[Jump](#h2)",
          "![](javascript:alert(1))",
        ].join("\n\n"),
      },
    };

    let searchMode: "empty" | "error" = "empty";
    const mock = createMockRuntime(richModel, {
      query(name) {
        if (name === "search_wiki") {
          if (searchMode === "error") {
            return Promise.reject(new Error("search failed"));
          }
          return Promise.resolve({
            content: [
              {
                type: "text",
                text: JSON.stringify({ query: "none", total: 0, hits: [] }),
              },
            ],
          });
        }
        if (name === "update_page") {
          return Promise.resolve({
            isError: true,
            content: [{ type: "text", text: "CAS conflict" }],
          });
        }
        if (name === "save") {
          return Promise.resolve({
            isError: true,
            content: [{ type: "text", text: "Disk full" }],
          });
        }
        if (name === "read_page") {
          return Promise.resolve({
            isError: true,
            content: [{ type: "text", text: "Page unreadable" }],
          });
        }
        return Promise.resolve({ content: [] });
      },
    });
    // Also override hostContext theme to undefined to exercise matchMedia dark detection
    mock.emitHostContext({});

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(createElement(WikiApp, { runtime: mock.runtime }));
      await Promise.resolve();
    });

    // All heading levels rendered including duplicate slug h2-1
    expect(host.querySelector("h1")?.id).toBe("h1-bold");
    expect(host.querySelector("h3")?.id).toBe("h3");
    expect(host.querySelector("h4")?.id).toBe("h4");
    expect(host.querySelector("h5")?.id).toBe("h5");
    expect(host.querySelector("h6")?.id).toBe("h6");
    expect(host.querySelector(".wiki-badge-p0")).not.toBeNull();
    expect(host.querySelector(".wiki-badge-p1")).not.toBeNull();
    expect(host.querySelector(".wiki-badge-p2")).not.toBeNull();
    expect(host.querySelector(".wiki-badge-p3")).not.toBeNull();
    expect(host.querySelector(".wiki-badge-default")).not.toBeNull();

    // Click anchor link inside markdown
    const anchorLink = Array.from(host.querySelectorAll(".wiki-prose a")).find(
      (a) => a.getAttribute("href") === "#h2",
    ) as HTMLAnchorElement | undefined;
    const h2 = host.querySelector("h2");
    if (h2) h2.scrollIntoView = vi.fn();
    act(() => {
      anchorLink?.click();
    });

    // Search empty result + Close search + Search error
    const searchInput =
      host.querySelector<HTMLInputElement>(".wiki-search-input")!;
    const inputDesc = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    );
    await act(async () => {
      inputDesc?.set?.call(searchInput, "nomatch");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(host.textContent).toContain("No matching content found.");

    const clearBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "Clear search",
    );
    act(() => {
      clearBtn?.click();
    });

    searchMode = "error";
    await act(async () => {
      inputDesc?.set?.call(searchInput, "boom");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(host.textContent).toContain("No matching content found.");
    const closeSearchBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Close search",
    );
    act(() => {
      closeSearchBtn?.click();
    });

    // Edit -> Apply error -> Cancel
    const editBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Edit",
    );
    act(() => {
      editBtn?.click();
    });
    const textarea = host.querySelector("textarea")!;
    const taDesc = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    );
    act(() => {
      taDesc?.set?.call(textarea, "# Modified\n");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const applyBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Apply",
    );
    await act(async () => {
      applyBtn?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Edit failed: CAS conflict");

    const cancelBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Cancel",
    );
    act(() => {
      cancelBtn?.click();
    });

    // Save error
    const saveBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Save",
    );
    await act(async () => {
      saveBtn?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Save failed: Disk full");

    // Navigate to uncached page that fails read_page -> loadError alert
    await act(async () => {
      mock.emitState({
        ...richModel,
        navigationRequest: { seq: 2, path: "other.md" },
      });
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(host.textContent).toContain("Failed to load page: Page unreadable");

    // Invalid model emits error view
    await act(async () => {
      mock.emitState({ invalid: true } as unknown as WikiModel);
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Viewer Error");
  });

  it("handles initial viewState, external/unsafe links, images, text-JSON fallback, and revision updates", async () => {
    const body = [
      "# Links & Media",
      "[External](https://example.com/docs)",
      "[Unsafe](javascript:alert(1))",
      "[Missing](./does-not-exist.md)",
      "![SafeImg](https://example.com/pic.png)",
      "![BadImg](javascript:evil)",
    ].join("\n\n");

    const model: WikiModel = {
      ...singleModel,
      title: "Media Doc",
      dirty: true,
      initialPage: {
        ...singleModel.initialPage!,
        title: "Links & Media",
        rawContent: body,
        bodyContent: body,
        revision: 0,
      },
    };

    const mock = createMockRuntime(model, {
      hostContext: { theme: "dark" },
      viewState: {
        activePage: "README.md",
        activeAnchor: "links-media",
        revision: 0,
      },
      query: (name) => {
        if (name === "save") {
          // Test text-JSON fallback without structuredContent and without bundleCid
          return Promise.resolve({
            content: [
              {
                type: "text",
                text: JSON.stringify({ status: "saved", revision: 1 }),
              },
            ],
          });
        }
        if (name === "session_state") {
          return Promise.resolve({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  model: { ...model, revision: 1, dirty: false },
                }),
              },
            ],
          });
        }
        // Empty response fallback -> throws "Empty tool response."
        return Promise.resolve({ content: [] });
      },
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(createElement(WikiApp, { runtime: mock.runtime }));
      await Promise.resolve();
    });

    expect(host.querySelector("[data-theme='dark']")).not.toBeNull();
    expect(
      host.querySelector("a[href='https://example.com/docs']"),
    ).not.toBeNull();
    expect(host.querySelector("a[href^='javascript:']")).toBeNull();
    expect(
      host.querySelector("img[src='https://example.com/pic.png']"),
    ).not.toBeNull();
    expect(host.querySelector("img[src^='javascript:']")).toBeNull();

    // Save without bundleCid using JSON-text fallback
    const saveBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Save",
    );
    await act(async () => {
      saveBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(host.textContent).toContain("Saved revision 1.");
    expect(host.textContent).toContain("Empty tool response.");

    // Emit state with new revision + readOnly: true
    await act(async () => {
      mock.emitState({
        ...model,
        revision: 2,
        readOnly: true,
        initialPage: {
          ...model.initialPage!,
          rawContent: "# Rev 2\n",
          bodyContent: "# Rev 2\n",
          revision: 2,
        },
      });
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(
      Array.from(host.querySelectorAll("button")).find(
        (b) => b.textContent.trim() === "Edit",
      ),
    ).toBeUndefined();
  });

  it("recovers from invalid initial model, toggles theme, and handles non-Error throws and fallback nav/backlink labels", async () => {
    const recoveredModel: WikiModel = {
      ...wikiModel,
      dirty: true,
      pages: {
        ...wikiModel.pages,
        "index.md": {
          ...wikiModel.pages["index.md"]!,
          backlinks: ["ghost.md"],
        },
        "orphan.md": {
          ...wikiModel.pages["index.md"]!,
          path: "orphan.md",
          title: "Orphan",
          backlinks: [],
        },
      },
      initialPage: {
        ...wikiModel.initialPage!,
        bodyContent:
          "# Home\n\n[GuideSec](docs/guide.md#setup-guide)\n![](https://example.com/noalt.png)\n",
        rawContent:
          "# Home\n\n[GuideSec](docs/guide.md#setup-guide)\n![](https://example.com/noalt.png)\n",
      },
    };

    const mock = createMockRuntime({ invalid: true } as unknown as WikiModel, {
      hostContext: { theme: "light" },
      viewState: { notActivePage: 1 },
      query: (name, args) => {
        if (name === "update_page") {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          return Promise.reject("non-error-edit");
        }
        if (name === "save") {
          return Promise.resolve({ isError: true, content: [] });
        }
        if (name === "read_page") {
          if (args?.path === "index.md") {
            return Promise.resolve({
              content: [{ type: "text", text: "{}" }],
              structuredContent: recoveredModel.initialPage,
            });
          }
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          return Promise.reject("non-error-read");
        }
        return Promise.resolve({ content: [] });
      },
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(createElement(WikiApp, { runtime: mock.runtime }));
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Invalid wiki bundle payload.");

    // Transition from invalid model to valid model
    await act(async () => {
      mock.emitState(recoveredModel);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(
      host.querySelector("a[href='#docs/guide.md#setup-guide']"),
    ).not.toBeNull();
    expect(host.textContent).toContain("ghost.md");

    // Toggle theme button twice (light -> dark -> light)
    const themeBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.toLowerCase().includes("theme"),
    );
    act(() => {
      themeBtn?.click();
    });
    expect(host.querySelector(".wiki-shell")?.getAttribute("data-theme")).toBe(
      "dark",
    );
    act(() => {
      themeBtn?.click();
    });
    expect(host.querySelector(".wiki-shell")?.getAttribute("data-theme")).toBe(
      "light",
    );

    // Edit -> Apply throws non-Error string
    const editBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Edit",
    );
    act(() => {
      editBtn?.click();
    });
    const applyBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Apply",
    );
    await act(async () => {
      applyBtn?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Edit failed: non-error-edit");

    const cancelBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Cancel",
    );
    act(() => {
      cancelBtn?.click();
    });

    // Save returns isError with empty content -> "Tool call failed."
    const saveBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent.trim() === "Save",
    );
    await act(async () => {
      saveBtn?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Save failed: Tool call failed.");

    // Navigate to orphan page (not in nav -> idx < 0) + read_page throws non-Error string
    await act(async () => {
      mock.emitState({
        ...recoveredModel,
        navigationRequest: { seq: 10, path: "orphan.md" },
      });
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(host.textContent).toContain("Failed to load page: non-error-read");
  });

  it("WI95: hides sidebar, toggle, breadcrumb, backlinks, and pager for a one-page wiki.yaml model", async () => {
    const onePageWikiModel: WikiModel = {
      ...wikiModel,
      mode: "wiki",
      nav: [
        {
          group: "Guides",
          items: [{ path: "index.md", title: "Home" }],
        },
      ],
      pages: {
        "index.md": {
          ...wikiModel.pages["index.md"]!,
          outgoingLinks: [],
          backlinks: [],
          prevPath: null,
          nextPath: null,
        },
      },
      orderedPaths: ["index.md"],
      initialPage: {
        ...wikiModel.initialPage!,
        backlinks: [],
        prevPath: null,
        nextPath: null,
      },
    };
    const mock = createMockRuntime(onePageWikiModel);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(createElement(WikiApp, { runtime: mock.runtime }));
      await Promise.resolve();
    });

    expect(host.querySelector(".wiki-mode-single")).not.toBeNull();
    expect(host.querySelector(".wiki-sidebar")).toBeNull();
    expect(
      Array.from(host.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === "Toggle sidebar",
      ),
    ).toBeUndefined();
    expect(host.querySelector(".wiki-breadcrumb")).toBeNull();
    expect(host.querySelector(".wiki-backlinks")).toBeNull();
    expect(host.querySelector(".wiki-pager")).toBeNull();
  });
});
