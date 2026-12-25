import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  decodeBase64Bytes,
  detectPreviewKind,
  formatByteSize,
  formatHexDump,
  parseBoundedJson,
  parseBoundedYaml,
  type PreviewKind,
} from "./format.js";
import {
  BINARY_HEX_PREVIEW_BYTES,
  DEFAULT_PREVIEW_CUMULATIVE_BYTES,
  MAX_LIST_LIMIT,
  MAX_SLICE_BYTES,
  type ChildEntryDto,
  type InspectRootResponse,
  type InspectorClientPort,
  type ReadSliceResponse,
} from "./model.js";

export interface InspectorAppProps {
  readonly client: InspectorClientPort;
  readonly maxPreviewBytes?: number;
}

interface DirNodeState {
  readonly loading: boolean;
  readonly error: string | null;
  readonly expanded: boolean;
  readonly loaded: boolean;
  readonly entries: readonly ChildEntryDto[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

interface FilePreviewState {
  readonly path: string;
  readonly cid: string | null;
  readonly kind: "file" | "block";
  readonly loading: boolean;
  readonly error: string | null;
  readonly encoding: "utf-8" | "binary" | null;
  readonly text: string;
  readonly prefixBytes: Uint8Array;
  readonly hexPreview: string | null;
  readonly totalLength: number | null;
  readonly loadedBytes: number;
  readonly nextOffset: number | null;
  readonly truncated: boolean;
  readonly previewLimitReached: boolean;
}

const utf8Encoder = new TextEncoder();

function appendPrefixBytes(
  prev: Uint8Array,
  slice: ReadSliceResponse,
): Uint8Array {
  if (prev.byteLength >= BINARY_HEX_PREVIEW_BYTES) {
    return prev;
  }
  const dataBase64: string | undefined = slice.dataBase64;
  const raw =
    dataBase64 && dataBase64.length > 0
      ? decodeBase64Bytes(dataBase64)
      : slice.text && slice.text.length > 0
        ? utf8Encoder.encode(slice.text)
        : new Uint8Array(0);
  if (raw.byteLength === 0) {
    return prev;
  }
  const remaining = BINARY_HEX_PREVIEW_BYTES - prev.byteLength;
  const take = raw.subarray(0, Math.min(raw.byteLength, remaining));
  const combined = new Uint8Array(prev.byteLength + take.byteLength);
  combined.set(prev, 0);
  combined.set(take, prev.byteLength);
  return combined;
}

interface VisibleTreeRow {
  readonly entry: ChildEntryDto;
  readonly depth: number;
}

function toErrorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function InspectorApp({
  client,
  maxPreviewBytes = DEFAULT_PREVIEW_CUMULATIVE_BYTES,
}: InspectorAppProps) {
  const [root, setRoot] = useState<InspectRootResponse | null>(null);
  const [rootLoading, setRootLoading] = useState(true);
  const [rootError, setRootError] = useState<string | null>(null);
  const [copiedCid, setCopiedCid] = useState(false);

  const [dirs, setDirs] = useState<Record<string, DirNodeState>>({});
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<FilePreviewState | null>(null);
  const [structuredMode, setStructuredMode] = useState<"formatted" | "raw">(
    "formatted",
  );
  const [showCorruptRaw, setShowCorruptRaw] = useState(false);

  const previewRequestSeq = useRef(0);

  const loadDirectoryPage = useCallback(
    async (dirPath: string, cursor: string | null, append: boolean) => {
      setDirs((prev) => {
        const existing = prev[dirPath];
        return {
          ...prev,
          [dirPath]: {
            loading: true,
            error: null,
            expanded: true,
            loaded: existing?.loaded ?? false,
            entries: append && existing ? existing.entries : [],
            nextCursor: existing?.nextCursor ?? null,
            hasMore: existing?.hasMore ?? false,
          },
        };
      });

      try {
        const page = await client.listChildren({
          path: dirPath,
          cursor,
          limit: MAX_LIST_LIMIT,
        });
        setDirs((prev) => {
          const existing = prev[dirPath];
          const entries =
            append && existing
              ? [...existing.entries, ...page.entries]
              : page.entries;
          return {
            ...prev,
            [dirPath]: {
              loading: false,
              error: null,
              expanded: true,
              loaded: true,
              entries,
              nextCursor: page.nextCursor,
              hasMore: page.hasMore,
            },
          };
        });
      } catch (cause) {
        setDirs((prev) => {
          const existing = prev[dirPath];
          return {
            ...prev,
            [dirPath]: {
              loading: false,
              error: toErrorMessage(cause),
              expanded: true,
              loaded: existing?.loaded ?? false,
              entries: existing?.entries ?? [],
              nextCursor: existing?.nextCursor ?? null,
              hasMore: existing?.hasMore ?? false,
            },
          };
        });
      }
    },
    [client],
  );

  const loadFileSlice = useCallback(
    async (
      targetPath: string,
      kind: "file" | "block",
      offset: number,
      append: boolean,
    ) => {
      const seq = ++previewRequestSeq.current;
      const remainingBudget = Math.max(0, maxPreviewBytes - offset);
      const length = Math.min(MAX_SLICE_BYTES, Math.max(1, remainingBudget));

      setPreview((prev) => {
        if (append && prev && prev.path === targetPath) {
          return { ...prev, loading: true, error: null };
        }
        return {
          path: targetPath,
          cid: null,
          kind,
          loading: true,
          error: null,
          encoding: null,
          text: "",
          prefixBytes: new Uint8Array(0),
          hexPreview: null,
          totalLength: null,
          loadedBytes: 0,
          nextOffset: null,
          truncated: false,
          previewLimitReached: false,
        };
      });

      try {
        const slice: ReadSliceResponse = await client.readSlice({
          path: targetPath,
          offset,
          length,
        });
        if (seq !== previewRequestSeq.current) {
          return;
        }
        setPreview((prev) => {
          const isSameAppend =
            append && prev !== null && prev.path === targetPath;
          const prevText = isSameAppend ? prev.text : "";
          const prevLoaded = isSameAppend ? prev.loadedBytes : 0;
          const prevPrefix = isSameAppend
            ? prev.prefixBytes
            : new Uint8Array(0);
          const nextPrefix = appendPrefixBytes(prevPrefix, slice);
          const nextLoaded = prevLoaded + slice.actualLength;
          const encoding =
            (isSameAppend && prev.encoding === "binary") ||
            slice.encoding === "binary"
              ? "binary"
              : "utf-8";
          const hitCap = slice.truncated && nextLoaded >= maxPreviewBytes;
          const hexPreview =
            encoding === "binary"
              ? (slice.hexPreview ??
                (isSameAppend ? prev.hexPreview : null) ??
                (nextPrefix.byteLength > 0
                  ? formatHexDump(nextPrefix, BINARY_HEX_PREVIEW_BYTES)
                  : null))
              : null;
          return {
            path: targetPath,
            cid: slice.cid,
            kind: slice.kind,
            loading: false,
            error: null,
            encoding,
            text: encoding === "utf-8" ? prevText + (slice.text ?? "") : "",
            prefixBytes: nextPrefix,
            hexPreview,
            totalLength: slice.totalLength,
            loadedBytes: nextLoaded,
            nextOffset: hitCap ? null : slice.nextOffset,
            truncated: slice.truncated,
            previewLimitReached: hitCap,
          };
        });
      } catch (cause) {
        if (seq !== previewRequestSeq.current) {
          return;
        }
        setPreview((prev) => ({
          path: targetPath,
          cid: prev?.path === targetPath ? prev.cid : null,
          kind,
          loading: false,
          error: toErrorMessage(cause),
          encoding: prev?.path === targetPath ? prev.encoding : null,
          text: prev?.path === targetPath ? prev.text : "",
          prefixBytes:
            prev?.path === targetPath ? prev.prefixBytes : new Uint8Array(0),
          hexPreview: prev?.path === targetPath ? prev.hexPreview : null,
          totalLength: prev?.path === targetPath ? prev.totalLength : null,
          loadedBytes: prev?.path === targetPath ? prev.loadedBytes : 0,
          nextOffset: prev?.path === targetPath ? prev.nextOffset : null,
          truncated: prev?.path === targetPath ? prev.truncated : false,
          previewLimitReached:
            prev?.path === targetPath ? prev.previewLimitReached : false,
        }));
      }
    },
    [client, maxPreviewBytes],
  );

  const loadRoot = useCallback(async () => {
    setRootLoading(true);
    setRootError(null);
    setDirs({});
    setSelectedPath(null);
    setPreview(null);
    setShowCorruptRaw(false);
    try {
      const info = await client.inspectRoot();
      setRoot(info);
      setRootLoading(false);
      if (info.kind === "bundle" || info.kind === "directory") {
        void loadDirectoryPage("", null, false);
      } else {
        setSelectedPath("");
        void loadFileSlice("", info.kind, 0, false);
      }
    } catch (cause) {
      setRoot(null);
      setRootError(toErrorMessage(cause));
      setRootLoading(false);
    }
  }, [client, loadDirectoryPage, loadFileSlice]);

  useEffect(() => {
    void loadRoot();
  }, [loadRoot]);

  const toggleDirectory = useCallback(
    (dirPath: string) => {
      const existing = dirs[dirPath];
      if (!existing || !existing.loaded) {
        void loadDirectoryPage(dirPath, null, false);
        return;
      }
      setDirs((prev) => {
        const current = prev[dirPath];
        if (!current) return prev;
        return {
          ...prev,
          [dirPath]: { ...current, expanded: !current.expanded },
        };
      });
    },
    [dirs, loadDirectoryPage],
  );

  const selectEntry = useCallback(
    (entry: ChildEntryDto) => {
      setSelectedPath(entry.path);
      setStructuredMode("formatted");
      if (entry.kind === "directory" || entry.kind === "bundle") {
        toggleDirectory(entry.path);
      } else {
        void loadFileSlice(entry.path, entry.kind, 0, false);
      }
    },
    [loadFileSlice, toggleDirectory],
  );

  const visibleRows = useMemo(() => {
    const rows: VisibleTreeRow[] = [];
    const visit = (dirPath: string, depth: number) => {
      const state = dirs[dirPath];
      if (!state) return;
      for (const entry of state.entries) {
        rows.push({ entry, depth });
        if (entry.kind === "directory" || entry.kind === "bundle") {
          const childState = dirs[entry.path];
          if (childState?.expanded) {
            visit(entry.path, depth + 1);
          }
        }
      }
    };
    visit("", 0);
    return rows;
  }, [dirs]);

  const handleTreeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (visibleRows.length === 0) return;
      const currentIdx = visibleRows.findIndex(
        (row) => row.entry.path === selectedPath,
      );
      if (event.key === "ArrowDown") {
        event.preventDefault();
        const next =
          visibleRows[Math.min(visibleRows.length - 1, currentIdx + 1)];
        if (next) setSelectedPath(next.entry.path);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        const prev =
          visibleRows[Math.max(0, currentIdx <= 0 ? 0 : currentIdx - 1)];
        if (prev) setSelectedPath(prev.entry.path);
      } else if (event.key === "Enter" || event.key === " ") {
        const current = visibleRows[currentIdx];
        if (current) {
          event.preventDefault();
          selectEntry(current.entry);
        }
      } else if (event.key === "ArrowRight") {
        const current = visibleRows[currentIdx];
        if (
          current &&
          (current.entry.kind === "directory" ||
            current.entry.kind === "bundle")
        ) {
          event.preventDefault();
          const st = dirs[current.entry.path];
          if (!st || !st.expanded) {
            toggleDirectory(current.entry.path);
          }
        }
      } else if (event.key === "ArrowLeft") {
        const current = visibleRows[currentIdx];
        if (
          current &&
          (current.entry.kind === "directory" ||
            current.entry.kind === "bundle")
        ) {
          const st = dirs[current.entry.path];
          if (st?.expanded) {
            event.preventDefault();
            toggleDirectory(current.entry.path);
          }
        }
      }
    },
    [dirs, selectEntry, selectedPath, toggleDirectory, visibleRows],
  );

  const handleCopyCid = useCallback(async () => {
    if (!root) return;
    try {
      await navigator.clipboard.writeText(root.rootCid);
      setCopiedCid(true);
      setTimeout(() => {
        setCopiedCid(false);
      }, 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }, [root]);

  const previewPath = preview?.path || root?.targetName || "";
  const previewKind: PreviewKind = useMemo(() => {
    if (!preview || preview.encoding === null) return "text";
    return detectPreviewKind(previewPath, preview.encoding);
  }, [preview, previewPath]);

  const parsedStructured = useMemo(() => {
    if (!preview || preview.encoding !== "utf-8" || preview.truncated) {
      return null;
    }
    if (previewKind === "json") {
      return parseBoundedJson(preview.text);
    }
    if (previewKind === "yaml") {
      return parseBoundedYaml(preview.text);
    }
    return null;
  }, [preview, previewKind]);

  if (rootLoading) {
    return (
      <main className="bi-shell bi-center" aria-busy="true">
        <div className="bi-status-card">Loading target metadata…</div>
      </main>
    );
  }

  if (rootError || !root) {
    return (
      <main className="bi-shell bi-center">
        <div className="bi-status-card bi-error-card" role="alert">
          <h2>Failed to inspect target</h2>
          <p>{rootError ?? "Unknown error"}</p>
          <button
            type="button"
            className="bi-btn"
            onClick={() => void loadRoot()}
          >
            Retry
          </button>
        </div>
      </main>
    );
  }

  const isContainer = root.kind === "bundle" || root.kind === "directory";
  const rootDirState = dirs[""];

  return (
    <div className="bi-shell">
      <header className="bi-header">
        <div className="bi-header-main">
          <div className="bi-title-row">
            <span className={`bi-badge bi-badge-${root.kind}`}>
              {root.kind}
            </span>
            <span className="bi-badge bi-badge-ro">read-only</span>
            <h1 className="bi-title">{root.title ?? "Bundle Inspector"}</h1>
          </div>
          <div className="bi-cid-row">
            <code className="bi-cid" data-testid="root-cid">
              {root.rootCid}
            </code>
            <button
              type="button"
              className="bi-btn bi-btn-sm"
              onClick={() => void handleCopyCid()}
            >
              {copiedCid ? "Copied" : "Copy CID"}
            </button>
          </div>
          {root.description && (
            <p className="bi-description">{root.description}</p>
          )}
        </div>
        <dl className="bi-meta-grid">
          {root.type && (
            <div>
              <dt>Type</dt>
              <dd>{root.type}</dd>
            </div>
          )}
          {root.typeCid && (
            <div>
              <dt>Type CID</dt>
              <dd>
                <code>{root.typeCid}</code>
              </dd>
            </div>
          )}
          {root.entry && (
            <div>
              <dt>Entry</dt>
              <dd>
                <code>{root.entry}</code>
              </dd>
            </div>
          )}
          {root.entries !== null && (
            <div>
              <dt>Entries</dt>
              <dd>{root.entries}</dd>
            </div>
          )}
          {root.size !== null && (
            <div>
              <dt>Size</dt>
              <dd>{formatByteSize(Number(root.size))}</dd>
            </div>
          )}
        </dl>
      </header>

      {root.manifestDiagnostic.status === "corrupt" && (
        <section className="bi-banner bi-banner-warn" role="alert">
          <div className="bi-banner-row">
            <strong>Corrupt manifest:</strong>{" "}
            <span>{root.manifestDiagnostic.message}</span>
            {root.manifestDiagnostic.rawPreview && (
              <button
                type="button"
                className="bi-btn bi-btn-sm"
                onClick={() => {
                  setShowCorruptRaw((v) => !v);
                }}
              >
                {showCorruptRaw
                  ? "Hide raw .bundle.yaml"
                  : "View raw .bundle.yaml"}
              </button>
            )}
          </div>
          {showCorruptRaw && root.manifestDiagnostic.rawPreview && (
            <pre className="bi-code bi-corrupt-preview">
              <code>{root.manifestDiagnostic.rawPreview}</code>
            </pre>
          )}
        </section>
      )}

      <div className={isContainer ? "bi-body bi-split" : "bi-body bi-single"}>
        {isContainer && (
          <aside className="bi-tree-pane" aria-label="Directory tree">
            <div className="bi-pane-header">
              <span>Files</span>
              <button
                type="button"
                className="bi-btn bi-btn-sm"
                onClick={() => void loadDirectoryPage("", null, false)}
              >
                Refresh
              </button>
            </div>
            <div
              className="bi-tree"
              role="tree"
              tabIndex={0}
              onKeyDown={handleTreeKeyDown}
            >
              {rootDirState?.loading && !rootDirState.loaded && (
                <div className="bi-empty">Loading directory…</div>
              )}
              {rootDirState?.error && (
                <div className="bi-inline-error" role="alert">
                  <span>{rootDirState.error}</span>
                  <button
                    type="button"
                    className="bi-btn bi-btn-sm"
                    onClick={() => void loadDirectoryPage("", null, false)}
                  >
                    Retry
                  </button>
                </div>
              )}
              {rootDirState?.loaded &&
                !rootDirState.error &&
                rootDirState.entries.length === 0 && (
                  <div className="bi-empty">Empty directory</div>
                )}
              {visibleRows.map(({ entry, depth }) => {
                const isDir =
                  entry.kind === "directory" || entry.kind === "bundle";
                const childState = isDir ? dirs[entry.path] : undefined;
                const isSelected = selectedPath === entry.path;
                return (
                  <div key={entry.path}>
                    <button
                      type="button"
                      role="treeitem"
                      aria-selected={isSelected}
                      aria-expanded={
                        isDir ? Boolean(childState?.expanded) : undefined
                      }
                      className={`bi-tree-item${isSelected ? " is-selected" : ""}`}
                      style={{ paddingLeft: `${String(12 + depth * 16)}px` }}
                      onClick={() => {
                        selectEntry(entry);
                      }}
                    >
                      <span className="bi-tree-icon" aria-hidden="true">
                        {isDir ? (childState?.expanded ? "▾" : "▸") : "•"}
                      </span>
                      <span className="bi-tree-name">{entry.name}</span>
                      <span className="bi-tree-kind">{entry.kind}</span>
                    </button>
                    {isDir && childState?.expanded && childState.error && (
                      <div
                        className="bi-inline-error"
                        style={{ paddingLeft: `${String(28 + depth * 16)}px` }}
                        role="alert"
                      >
                        <span>{childState.error}</span>
                        <button
                          type="button"
                          className="bi-btn bi-btn-sm"
                          onClick={() =>
                            void loadDirectoryPage(entry.path, null, false)
                          }
                        >
                          Retry
                        </button>
                      </div>
                    )}
                    {isDir &&
                      childState?.expanded &&
                      childState.hasMore &&
                      childState.nextCursor && (
                        <div
                          className="bi-load-more-row"
                          style={{
                            paddingLeft: `${String(28 + depth * 16)}px`,
                          }}
                        >
                          <button
                            type="button"
                            className="bi-btn bi-btn-sm"
                            disabled={childState.loading}
                            onClick={() =>
                              void loadDirectoryPage(
                                entry.path,
                                childState.nextCursor,
                                true,
                              )
                            }
                          >
                            {childState.loading ? "Loading…" : "Load more"}
                          </button>
                        </div>
                      )}
                  </div>
                );
              })}
              {rootDirState?.hasMore && rootDirState.nextCursor && (
                <div className="bi-load-more-row">
                  <button
                    type="button"
                    className="bi-btn bi-btn-sm"
                    disabled={rootDirState.loading}
                    onClick={() =>
                      void loadDirectoryPage("", rootDirState.nextCursor, true)
                    }
                  >
                    {rootDirState.loading ? "Loading…" : "Load more entries"}
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}

        <section className="bi-preview-pane" aria-label="Content preview">
          {!preview ? (
            <div className="bi-empty">
              Select a file from the tree to inspect its read-only preview.
            </div>
          ) : (
            <>
              <div className="bi-pane-header">
                <div className="bi-preview-title">
                  <code>{previewPath || "/"}</code>
                  {preview.totalLength !== null && (
                    <span className="bi-muted">
                      {formatByteSize(preview.totalLength)}
                    </span>
                  )}
                  {previewKind === "html" && (
                    <span className="bi-badge bi-badge-ro">
                      escaped text (never executed)
                    </span>
                  )}
                </div>
                {parsedStructured?.ok && (
                  <div className="bi-toggle-group">
                    <button
                      type="button"
                      className={`bi-btn bi-btn-sm${structuredMode === "formatted" ? " is-active" : ""}`}
                      onClick={() => {
                        setStructuredMode("formatted");
                      }}
                    >
                      Formatted
                    </button>
                    <button
                      type="button"
                      className={`bi-btn bi-btn-sm${structuredMode === "raw" ? " is-active" : ""}`}
                      onClick={() => {
                        setStructuredMode("raw");
                      }}
                    >
                      Raw
                    </button>
                  </div>
                )}
              </div>

              {preview.error && (
                <div className="bi-inline-error" role="alert">
                  <span>{preview.error}</span>
                  <button
                    type="button"
                    className="bi-btn bi-btn-sm"
                    onClick={() =>
                      void loadFileSlice(
                        preview.path,
                        preview.kind,
                        preview.loadedBytes,
                        preview.loadedBytes > 0,
                      )
                    }
                  >
                    Retry
                  </button>
                </div>
              )}

              {parsedStructured && !parsedStructured.ok && (
                <div className="bi-banner bi-banner-info">
                  Showing plain text fallback ({parsedStructured.reason}).
                </div>
              )}

              {preview.previewLimitReached && (
                <div className="bi-banner bi-banner-info" role="status">
                  Preview limit reached ({formatByteSize(maxPreviewBytes)}). Use{" "}
                  <code>read_slice</code> or <code>ipab fs cat</code> to inspect
                  further bytes.
                </div>
              )}

              <div className="bi-preview-content">
                {preview.loading && preview.loadedBytes === 0 ? (
                  <div className="bi-empty">Loading preview…</div>
                ) : preview.encoding === "binary" ? (
                  <div className="bi-binary-view">
                    <div className="bi-banner bi-banner-info">
                      Binary content (
                      {preview.totalLength !== null
                        ? formatByteSize(preview.totalLength)
                        : `${String(preview.loadedBytes)} bytes loaded`}
                      ). Showing first 256 bytes as hex:
                    </div>
                    <pre className="bi-code bi-hex">
                      <code>{preview.hexPreview ?? "(no bytes)"}</code>
                    </pre>
                  </div>
                ) : preview.totalLength === 0 ||
                  (!preview.loading && preview.loadedBytes === 0) ? (
                  <div className="bi-empty">Empty file (0 bytes)</div>
                ) : (
                  <pre className="bi-code" data-testid="preview-code">
                    <code>
                      {parsedStructured?.ok && structuredMode === "formatted"
                        ? parsedStructured.formatted
                        : preview.text}
                    </code>
                  </pre>
                )}
              </div>

              {preview.encoding === "utf-8" &&
                preview.nextOffset !== null &&
                !preview.previewLimitReached && (
                  <div className="bi-preview-footer">
                    <span className="bi-muted">
                      Loaded {formatByteSize(preview.loadedBytes)}
                      {preview.totalLength !== null
                        ? ` of ${formatByteSize(preview.totalLength)}`
                        : ""}
                    </span>
                    <button
                      type="button"
                      className="bi-btn bi-btn-sm"
                      disabled={preview.loading}
                      onClick={() =>
                        void loadFileSlice(
                          preview.path,
                          preview.kind,
                          preview.nextOffset!,
                          true,
                        )
                      }
                    >
                      {preview.loading ? "Loading…" : "Load more"}
                    </button>
                  </div>
                )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
