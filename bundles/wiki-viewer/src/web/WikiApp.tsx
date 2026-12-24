import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  mountViewerSelection,
  type McpAppHostContext,
  type ViewerRuntime,
  type ViewerSelectionController,
} from "@ipab/viewer-sdk/view";
import { decodeUtf8Chunks } from "../shared/chunking.js";
import {
  isWikiModel,
  type WikiModel,
  type WikiNavGroup,
  type WikiPageContent,
  type WikiPageMeta,
  type WikiSearchResult,
  type WikiViewState,
} from "../shared/model.js";
import {
  canGoBack,
  canGoForward,
  createNavHistory,
  pushNavHistory,
  stepNavHistory,
  type NavHistoryState,
} from "../shared/nav-history.js";
import {
  sanitizeWikiImageSrc,
  sanitizeWikiLink,
  wikiUrlTransform,
} from "../shared/sanitize.js";
import { headingBaseSlug, parseFrontmatter } from "../shared/wiki-index.js";
import { isWikiCitationValid, wikiTarget } from "./citations.js";

function extractTextFromChildren(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractTextFromChildren).join("");
  }
  if (
    node &&
    typeof node === "object" &&
    "props" in node &&
    node.props &&
    typeof node.props === "object" &&
    "children" in node.props
  ) {
    return extractTextFromChildren(
      (node.props as { children?: unknown }).children,
    );
  }
  return "";
}

function getTagClass(tag: string): string {
  const lower = tag.trim().toLowerCase();
  if (lower === "p0" || lower === "critical") return "wiki-badge wiki-badge-p0";
  if (lower === "p1" || lower === "high") return "wiki-badge wiki-badge-p1";
  if (lower === "p2" || lower === "medium") return "wiki-badge wiki-badge-p2";
  if (lower === "p3" || lower === "low") return "wiki-badge wiki-badge-p3";
  return "wiki-badge wiki-badge-default";
}

function resolveTheme(
  context: McpAppHostContext,
  fallback: "light" | "dark",
): "light" | "dark" {
  if (context.theme === "dark" || context.theme === "light") {
    return context.theme;
  }
  return fallback;
}

function detectInitialTheme(context: McpAppHostContext): "light" | "dark" {
  if (context.theme === "dark" || context.theme === "light") {
    return context.theme;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

function readViewState(viewState: unknown): WikiViewState | null {
  if (typeof viewState !== "object" || viewState === null) return null;
  const record = viewState as Record<string, unknown>;
  if (typeof record.activePage !== "string") return null;
  return {
    activePage: record.activePage,
    ...(typeof record.activeAnchor === "string"
      ? { activeAnchor: record.activeAnchor }
      : {}),
    ...(typeof record.revision === "number"
      ? { revision: record.revision }
      : {}),
  };
}

function extractStructured<T>(result: {
  readonly isError?: boolean | undefined;
  readonly structuredContent?: unknown;
  readonly content?:
    | ReadonlyArray<{
        readonly type: string;
        readonly text?: string | undefined;
      }>
    | undefined;
}): T {
  if (result.isError) {
    const firstText = result.content?.find((c) => c.type === "text")?.text;
    throw new Error(firstText ?? "Tool call failed.");
  }
  if (result.structuredContent !== undefined) {
    return result.structuredContent as T;
  }
  const firstText = result.content?.find((c) => c.type === "text")?.text;
  if (firstText) {
    return JSON.parse(firstText) as T;
  }
  throw new Error("Empty tool response.");
}

interface SearchResponse {
  readonly query: string;
  readonly total: number;
  readonly hits: readonly WikiSearchResult[];
}

interface PageChunkResponse {
  readonly path: string;
  readonly part: number;
  readonly count: number;
  readonly dataBase64: string;
}

interface SaveResponse {
  readonly status: string;
  readonly bundleCid?: string;
  readonly revision: number;
}

export interface WikiAppProps {
  readonly runtime: ViewerRuntime<WikiModel>;
}

export function WikiApp({ runtime }: WikiAppProps) {
  const [sessionState, setSessionState] = useState(runtime.current);
  const [model, setModel] = useState<WikiModel | null>(() =>
    isWikiModel(runtime.current.model) ? runtime.current.model : null,
  );
  const [error, setError] = useState<string | null>(() =>
    isWikiModel(runtime.current.model) ? null : "Invalid wiki bundle payload.",
  );

  const [theme, setTheme] = useState<"light" | "dark">(() =>
    detectInitialTheme(runtime.hostContext),
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [history, setHistory] = useState<NavHistoryState | null>(() => {
    if (!isWikiModel(runtime.current.model)) return null;
    const vs = readViewState(runtime.current.meta.viewState);
    const initial =
      vs?.activePage && runtime.current.model.pages[vs.activePage]
        ? vs.activePage
        : runtime.current.model.home;
    return createNavHistory(initial);
  });
  const [activeAnchor, setActiveAnchor] = useState<string | undefined>(() => {
    const vs = readViewState(runtime.current.meta.viewState);
    return vs?.activeAnchor;
  });
  const [pageCache, setPageCache] = useState<
    Readonly<Record<string, WikiPageContent>>
  >(() =>
    isWikiModel(runtime.current.model) && runtime.current.model.initialPage
      ? {
          [runtime.current.model.initialPage.path]:
            runtime.current.model.initialPage,
        }
      : {},
  );
  const [loadingPage, setLoadingPage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<
    readonly WikiSearchResult[] | null
  >(null);
  const [searching, setSearching] = useState(false);

  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const contentRef = useRef<HTMLDivElement | null>(null);
  const modelRef = useRef<WikiModel | null>(model);
  modelRef.current = model;
  const selectionRef = useRef<ViewerSelectionController | null>(null);
  const lastNavSeqRef = useRef<number>(0);
  const lastModelRevisionRef = useRef<number>(
    isWikiModel(runtime.current.model) ? runtime.current.model.revision : 0,
  );
  const lastPublishedViewKeyRef = useRef<string>("");
  const loadSeqRef = useRef<number>(0);

  // Derive single-page chrome from page count without changing model.mode persistence.
  const isSingleMode =
    model !== null &&
    (model.mode === "single" || Object.keys(model.pages).length <= 1);
  const viewState = useMemo(
    () => readViewState(sessionState.meta.viewState),
    [sessionState.meta.viewState],
  );
  const knownPaths = useMemo(
    () => new Set(model ? Object.keys(model.pages) : []),
    [model],
  );

  useEffect(() => {
    const unsubState = runtime.subscribe((next) => {
      setSessionState(next);
      if (isWikiModel(next.model)) {
        setModel(next.model);
        setError(null);
      } else {
        setError("Invalid wiki bundle payload.");
      }
    });
    const unsubHost = runtime.subscribeHostContext((context) => {
      setTheme((prev) => resolveTheme(context, prev));
    });
    return () => {
      unsubState();
      unsubHost();
    };
  }, [runtime]);

  useEffect(() => {
    if (!model) return;
    if (model.revision !== lastModelRevisionRef.current) {
      lastModelRevisionRef.current = model.revision;
      setPageCache(
        model.initialPage
          ? { [model.initialPage.path]: model.initialPage }
          : {},
      );
    } else if (model.initialPage) {
      setPageCache((prev) => {
        const existing = prev[model.initialPage!.path];
        if (existing && existing.revision === model.initialPage!.revision) {
          return prev;
        }
        return { ...prev, [model.initialPage!.path]: model.initialPage! };
      });
    }
    setHistory((prev) => {
      if (!prev) {
        const initial = viewState?.activePage ?? model.home;
        return createNavHistory(model.pages[initial] ? initial : model.home);
      }
      const cur = prev.entries[prev.index];
      if (cur && model.pages[cur.path]) return prev;
      return createNavHistory(model.home);
    });
  }, [model, viewState?.activePage]);

  const activePage = useMemo(() => {
    if (!model) return null;
    const fromHistory = history?.entries[history.index]?.path;
    if (fromHistory && model.pages[fromHistory]) return fromHistory;
    if (viewState?.activePage && model.pages[viewState.activePage]) {
      return viewState.activePage;
    }
    return model.home;
  }, [model, history, viewState?.activePage]);

  const activePageMeta: WikiPageMeta | null = useMemo(() => {
    if (!model || !activePage) return null;
    return model.pages[activePage] ?? null;
  }, [model, activePage]);

  const activePageContent: WikiPageContent | null = useMemo(() => {
    if (!activePage || !model) return null;
    const cached = pageCache[activePage];
    if (cached && cached.revision === model.revision) {
      return cached;
    }
    return null;
  }, [activePage, model, pageCache]);

  const reassembleChunkedPage = useCallback(
    async (
      descriptor: WikiPageContent,
      expectedRevision: number,
    ): Promise<WikiPageContent> => {
      if (!descriptor.chunked || !descriptor.contentMeta) {
        return descriptor;
      }
      const { count } = descriptor.contentMeta;
      const parts: string[] = [];
      for (let part = 0; part < count; part += 1) {
        const rawChunk = await runtime.query("read_page_chunk", {
          path: descriptor.path,
          part,
        });
        const chunk = extractStructured<PageChunkResponse>(rawChunk);
        parts.push(chunk.dataBase64);
      }
      const rawContent = decodeUtf8Chunks(parts);
      const { body } = parseFrontmatter(rawContent);
      return {
        ...descriptor,
        rawContent,
        bodyContent: body,
        revision: expectedRevision,
        chunked: false,
      };
    },
    [runtime],
  );

  const loadPage = useCallback(
    async (path: string, expectedRevision: number) => {
      const seq = (loadSeqRef.current += 1);
      setLoadingPage(path);
      setLoadError(null);
      try {
        const rawCall = await runtime.query("read_page", { path });
        const rawResult = extractStructured<WikiPageContent>(rawCall);
        if (loadSeqRef.current !== seq) return;
        const resolved = await reassembleChunkedPage(
          rawResult,
          expectedRevision,
        );
        if (loadSeqRef.current !== seq) return;
        setPageCache((prev) => ({ ...prev, [resolved.path]: resolved }));
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (loadSeqRef.current === seq) {
          setLoadingPage(null);
        }
      }
    },
    [runtime, reassembleChunkedPage],
  );

  useEffect(() => {
    if (!model || !activePage) return;
    const cached = pageCache[activePage];
    if (cached && cached.revision === model.revision) return;
    void loadPage(activePage, model.revision);
  }, [model, activePage, pageCache, loadPage]);

  const scrollToAnchor = useCallback((slug: string) => {
    const container = contentRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[id="${CSS.escape(slug)}"]`,
    );
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  const navigateTo = useCallback(
    (path: string, anchor?: string) => {
      if (!model || !model.pages[path]) return;
      setEditing(false);
      setStatusMessage(null);
      const currentScrollTop = contentRef.current?.scrollTop ?? 0;
      setHistory((prev) =>
        prev
          ? pushNavHistory(prev, {
              path,
              ...(anchor ? { fragment: anchor } : {}),
              currentScrollTop,
            })
          : createNavHistory(path),
      );
      setActiveAnchor(anchor);
      if (anchor) {
        setTimeout(() => {
          scrollToAnchor(anchor);
        }, 50);
      } else if (contentRef.current) {
        contentRef.current.scrollTop = 0;
      }
    },
    [model, scrollToAnchor],
  );

  useEffect(() => {
    const req = model?.navigationRequest;
    if (!req || req.seq <= lastNavSeqRef.current) return;
    lastNavSeqRef.current = req.seq;
    navigateTo(req.path, req.anchor);
  }, [model?.navigationRequest, navigateTo]);

  useEffect(() => {
    if (!model || !activePage) return;
    const nextView: WikiViewState = {
      activePage,
      ...(activeAnchor ? { activeAnchor } : {}),
      revision: model.revision,
    };
    const key = JSON.stringify(nextView);
    if (key === lastPublishedViewKeyRef.current) return;
    lastPublishedViewKeyRef.current = key;
    void runtime.setViewState(nextView);
  }, [model, activePage, activeAnchor, runtime]);

  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;
    const controller = mountViewerSelection(runtime, {
      strategy: {
        type: "dom",
        root: container,
        isTargetValid: (locator) =>
          modelRef.current !== null &&
          isWikiCitationValid(locator, modelRef.current),
      },
      zIndex: { overlay: 18, dock: 30 },
    });
    selectionRef.current = controller;
    return () => {
      controller.dispose();
      selectionRef.current = null;
    };
  }, [runtime]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      void runtime
        .query("search_wiki", {
          query: trimmed,
          limit: 20,
        })
        .then((raw) => {
          if (!cancelled) {
            const res = extractStructured<SearchResponse>(raw);
            setSearchResults(res.hits);
            setSearching(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setSearchResults([]);
            setSearching(false);
          }
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, runtime]);

  const handleStartEdit = () => {
    if (!activePageContent || model?.readOnly) {
      return;
    }
    setDraftContent(activePageContent.rawContent);
    setEditing(true);
    setStatusMessage(null);
  };

  const handleApplyEdit = async () => {
    if (!model || !activePage || model.readOnly) {
      return;
    }
    setSaving(true);
    setStatusMessage(null);
    try {
      const raw = await runtime.query("update_page", {
        path: activePage,
        content: draftContent,
        expectedRevision: sessionState.meta.revision,
      });
      extractStructured(raw);
      setEditing(false);
      setStatusMessage("Staged edit (unsaved). Click Save to checkpoint.");
      const refreshed = await runtime.query("session_state", {});
      const nextState = extractStructured<{ model?: unknown }>(refreshed);
      if (isWikiModel(nextState.model)) {
        setModel(nextState.model);
      }
    } catch (err) {
      setStatusMessage(
        `Edit failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveBundle = async () => {
    if (!model || model.readOnly) return;
    setSaving(true);
    setStatusMessage(null);
    try {
      const raw = await runtime.query("save", {});
      const res = extractStructured<SaveResponse>(raw);
      setStatusMessage(
        res.bundleCid
          ? `Saved checkpoint ${res.bundleCid.slice(0, 14)}…`
          : `Saved revision ${String(res.revision)}.`,
      );
      const refreshed = await runtime.query("session_state", {});
      const nextState = extractStructured<{ model?: unknown }>(refreshed);
      if (isWikiModel(nextState.model)) {
        setModel(nextState.model);
      }
    } catch (err) {
      setStatusMessage(
        `Save failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const adjacentPages = useMemo(() => {
    if (!model || !activePage || isSingleMode) {
      return {
        prev: null as WikiPageMeta | null,
        next: null as WikiPageMeta | null,
      };
    }
    const idx = model.orderedPaths.indexOf(activePage);
    if (idx < 0) return { prev: null, next: null };
    const prevPath = idx > 0 ? model.orderedPaths[idx - 1] : undefined;
    const nextPath =
      idx < model.orderedPaths.length - 1
        ? model.orderedPaths[idx + 1]
        : undefined;
    return {
      prev: prevPath ? (model.pages[prevPath] ?? null) : null,
      next: nextPath ? (model.pages[nextPath] ?? null) : null,
    };
  }, [model, activePage, isSingleMode]);

  const markdownComponents = useMemo(() => {
    const slugCounts = new Map<string, number>();
    const makeHeading = (level: 1 | 2 | 3 | 4 | 5 | 6) => {
      return ({ children }: { children?: React.ReactNode | undefined }) => {
        const text = extractTextFromChildren(children);
        const base = headingBaseSlug(text);
        const count = slugCounts.get(base) ?? 0;
        slugCounts.set(base, count + 1);
        const slug = count === 0 ? base : `${base}-${String(count)}`;
        const targetAttrs = activePage
          ? wikiTarget(activePage, "heading", slug, text)
          : {};
        switch (level) {
          case 1:
            return (
              <h1 id={slug} {...targetAttrs}>
                {children}
              </h1>
            );
          case 2:
            return (
              <h2 id={slug} {...targetAttrs}>
                {children}
              </h2>
            );
          case 3:
            return (
              <h3 id={slug} {...targetAttrs}>
                {children}
              </h3>
            );
          case 4:
            return (
              <h4 id={slug} {...targetAttrs}>
                {children}
              </h4>
            );
          case 5:
            return (
              <h5 id={slug} {...targetAttrs}>
                {children}
              </h5>
            );
          case 6:
            return (
              <h6 id={slug} {...targetAttrs}>
                {children}
              </h6>
            );
        }
      };
    };

    return {
      h1: makeHeading(1),
      h2: makeHeading(2),
      h3: makeHeading(3),
      h4: makeHeading(4),
      h5: makeHeading(5),
      h6: makeHeading(6),
      a: ({
        href,
        children,
      }: {
        href?: string | undefined;
        children?: React.ReactNode | undefined;
      }) => {
        const decision = sanitizeWikiLink(href, activePage ?? "", knownPaths);
        if (decision.kind === "internal") {
          return (
            <a
              href={`#${decision.path}${decision.fragment ? `#${decision.fragment}` : ""}`}
              className="wiki-internal-link"
              onClick={(e) => {
                e.preventDefault();
                navigateTo(decision.path, decision.fragment);
              }}
            >
              {children}
            </a>
          );
        }
        if (decision.kind === "anchor") {
          return (
            <a
              href={`#${decision.fragment}`}
              onClick={(e) => {
                e.preventDefault();
                setActiveAnchor(decision.fragment);
                scrollToAnchor(decision.fragment);
              }}
            >
              {children}
            </a>
          );
        }
        if (decision.kind === "external") {
          return (
            <a
              href={decision.href}
              target="_blank"
              rel="noopener noreferrer"
              className="wiki-external-link"
            >
              {children}
            </a>
          );
        }
        return (
          <span
            className="wiki-blocked-link"
            title={`Blocked link: ${decision.reason}`}
          >
            {children}
          </span>
        );
      },
      img: ({
        src,
        alt,
      }: {
        src?: string | undefined;
        alt?: string | undefined;
      }) => {
        const decision = sanitizeWikiImageSrc(src);
        if (decision.safe) {
          return (
            <img
              src={decision.src}
              alt={alt ?? ""}
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          );
        }
        return (
          <span
            className="wiki-blocked-image"
            title={`Blocked image: ${decision.reason}`}
          >
            [{alt || "Blocked image"}]
          </span>
        );
      },
    };
  }, [activePage, knownPaths, navigateTo, scrollToAnchor]);

  if (error) {
    return (
      <div className="wiki-shell" data-theme={theme}>
        <div className="wiki-empty" role="alert">
          <h2>Viewer Error</h2>
          <p>{error}</p>
        </div>
      </div>
    );
  }

  if (!model || !activePage || !activePageMeta) {
    return (
      <div className="wiki-shell" data-theme={theme}>
        <div className="wiki-empty">
          <p>Loading document…</p>
        </div>
      </div>
    );
  }

  const effectiveReadOnly = model.readOnly;
  const effectiveDirty = model.dirty;

  const renderNavGroup = (group: WikiNavGroup, idx: number) => (
    <div className="wiki-nav-group" key={`g-${String(idx)}-${group.group}`}>
      <div className="wiki-nav-group-title">{group.group}</div>
      <div className="wiki-nav-group-items">
        {group.items.map((item) => {
          const meta = model.pages[item.path];
          const isActive = item.path === activePage;
          return (
            <button
              type="button"
              key={item.path}
              className={`wiki-nav-item${isActive ? " is-active" : ""}`}
              aria-current={isActive ? "page" : undefined}
              onClick={() => {
                navigateTo(item.path);
              }}
            >
              {item.title || meta?.title || item.path}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div
      className={`wiki-shell${isSingleMode ? " wiki-mode-single" : " wiki-mode-wiki"}`}
      data-theme={theme}
    >
      <header className="wiki-topbar">
        <div className="wiki-topbar-left">
          {!isSingleMode && (
            <>
              <button
                type="button"
                className="wiki-icon-btn"
                aria-label="Toggle sidebar"
                onClick={() => {
                  setSidebarOpen((v) => !v);
                }}
              >
                ☰
              </button>
              <button
                type="button"
                className="wiki-icon-btn"
                aria-label="Back"
                disabled={!history || !canGoBack(history)}
                onClick={() => {
                  setHistory((prev) =>
                    prev
                      ? stepNavHistory(
                          prev,
                          -1,
                          contentRef.current?.scrollTop ?? 0,
                        ).state
                      : prev,
                  );
                }}
              >
                ←
              </button>
              <button
                type="button"
                className="wiki-icon-btn"
                aria-label="Forward"
                disabled={!history || !canGoForward(history)}
                onClick={() => {
                  setHistory((prev) =>
                    prev
                      ? stepNavHistory(
                          prev,
                          1,
                          contentRef.current?.scrollTop ?? 0,
                        ).state
                      : prev,
                  );
                }}
              >
                →
              </button>
            </>
          )}
          <span className="wiki-topbar-title">{model.title}</span>
          {!isSingleMode && activePageMeta.title !== model.title && (
            <span className="wiki-topbar-sep">/ {activePageMeta.title}</span>
          )}
          {effectiveDirty && (
            <span className="wiki-badge wiki-badge-p1">Unsaved</span>
          )}
        </div>

        <div className="wiki-topbar-right">
          <div className="wiki-search-box">
            <input
              type="search"
              className="wiki-search-input"
              placeholder={isSingleMode ? "Search document…" : "Search wiki…"}
              aria-label={isSingleMode ? "Search document" : "Search wiki"}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="wiki-icon-btn"
                aria-label="Clear search"
                onClick={() => {
                  setSearchQuery("");
                }}
              >
                ×
              </button>
            )}
          </div>

          {!effectiveReadOnly && !editing && (
            <button
              type="button"
              className="wiki-btn"
              disabled={!activePageContent}
              onClick={handleStartEdit}
            >
              Edit
            </button>
          )}
          {!effectiveReadOnly && effectiveDirty && !editing && (
            <button
              type="button"
              className="wiki-btn wiki-btn-primary"
              disabled={saving}
              onClick={() => {
                void handleSaveBundle();
              }}
            >
              {saving ? "Saving…" : "Save"}
            </button>
          )}
          <button
            type="button"
            className="wiki-icon-btn"
            aria-label="Toggle theme"
            onClick={() => {
              setTheme((t) => (t === "light" ? "dark" : "light"));
            }}
          >
            {theme === "light" ? "☾" : "☀"}
          </button>
        </div>
      </header>

      {statusMessage && (
        <div className="wiki-status-bar" role="status">
          {statusMessage}
        </div>
      )}

      <div className="wiki-body">
        {!isSingleMode && sidebarOpen && (
          <aside className="wiki-sidebar" aria-label="Wiki navigation">
            <nav className="wiki-nav">
              {model.nav.map((group, idx) => renderNavGroup(group, idx))}
            </nav>
          </aside>
        )}

        <main className="wiki-main" ref={contentRef}>
          {searchResults !== null ? (
            <section
              className="wiki-search-results"
              aria-label="Search results"
            >
              <div className="wiki-search-header">
                <h2>
                  {searching
                    ? "Searching…"
                    : `${String(searchResults.length)} match${searchResults.length === 1 ? "" : "es"} for "${searchQuery.trim()}"`}
                </h2>
                <button
                  type="button"
                  className="wiki-btn"
                  onClick={() => {
                    setSearchQuery("");
                  }}
                >
                  Close search
                </button>
              </div>
              {searchResults.length === 0 && !searching ? (
                <p className="wiki-muted">No matching content found.</p>
              ) : (
                <ul className="wiki-search-list">
                  {searchResults.map((hit) => (
                    <li key={hit.path} className="wiki-search-item">
                      <button
                        type="button"
                        className="wiki-search-hit"
                        onClick={() => {
                          setSearchQuery("");
                          navigateTo(hit.path);
                        }}
                      >
                        <div className="wiki-search-hit-title">{hit.title}</div>
                        <div className="wiki-search-hit-snippet">
                          {hit.snippet}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : editing ? (
            <section className="wiki-editor" aria-label="Markdown editor">
              <div className="wiki-editor-toolbar">
                <span>Editing {activePage}</span>
                <div className="wiki-editor-actions">
                  <button
                    type="button"
                    className="wiki-btn"
                    disabled={saving}
                    onClick={() => {
                      setEditing(false);
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="wiki-btn wiki-btn-primary"
                    disabled={saving}
                    onClick={() => {
                      void handleApplyEdit();
                    }}
                  >
                    {saving ? "Applying…" : "Apply"}
                  </button>
                </div>
              </div>
              <textarea
                className="wiki-editor-textarea"
                value={draftContent}
                onChange={(e) => {
                  setDraftContent(e.target.value);
                }}
                spellCheck={false}
              />
            </section>
          ) : (
            <article className="wiki-article">
              <div className="wiki-article-meta">
                {activePageMeta.tags.length > 0 && (
                  <div className="wiki-tags">
                    {activePageMeta.tags.map((tag) => (
                      <span key={tag} className={getTagClass(tag)}>
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {loadError ? (
                <div className="wiki-error" role="alert">
                  Failed to load page: {loadError}
                </div>
              ) : !activePageContent || loadingPage === activePage ? (
                <div className="wiki-loading">Loading page…</div>
              ) : (
                <div className="wiki-prose">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    urlTransform={wikiUrlTransform}
                    components={markdownComponents}
                  >
                    {activePageContent.bodyContent}
                  </ReactMarkdown>
                </div>
              )}

              {!isSingleMode && activePageMeta.backlinks.length > 0 && (
                <section className="wiki-backlinks" aria-label="Backlinks">
                  <h3>Referenced by</h3>
                  <ul>
                    {activePageMeta.backlinks.map((srcPath) => (
                      <li key={srcPath}>
                        <button
                          type="button"
                          className="wiki-link-btn"
                          onClick={() => {
                            navigateTo(srcPath);
                          }}
                        >
                          {model.pages[srcPath]?.title ?? srcPath}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {!isSingleMode && (adjacentPages.prev || adjacentPages.next) && (
                <nav className="wiki-pager" aria-label="Page pagination">
                  {adjacentPages.prev ? (
                    <button
                      type="button"
                      className="wiki-pager-btn"
                      onClick={() => {
                        if (adjacentPages.prev) {
                          navigateTo(adjacentPages.prev.path);
                        }
                      }}
                    >
                      ← {adjacentPages.prev.title}
                    </button>
                  ) : (
                    <span />
                  )}
                  {adjacentPages.next && (
                    <button
                      type="button"
                      className="wiki-pager-btn"
                      onClick={() => {
                        if (adjacentPages.next) {
                          navigateTo(adjacentPages.next.path);
                        }
                      }}
                    >
                      {adjacentPages.next.title} →
                    </button>
                  )}
                </nav>
              )}
            </article>
          )}
        </main>

        {activePageMeta.headings.length > 0 && !editing && (
          <aside className="wiki-toc" aria-label="Table of contents">
            <div className="wiki-toc-title">On this page</div>
            <ul className="wiki-toc-list">
              {activePageMeta.headings.map((h) => (
                <li
                  key={h.slug}
                  className={`wiki-toc-item wiki-toc-l${String(h.depth)}${activeAnchor === h.slug ? " is-active" : ""}`}
                >
                  <a
                    href={`#${h.slug}`}
                    onClick={(e) => {
                      e.preventDefault();
                      setActiveAnchor(h.slug);
                      scrollToAnchor(h.slug);
                    }}
                  >
                    {h.text}
                  </a>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </div>
  );
}
