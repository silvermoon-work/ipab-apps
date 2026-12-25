import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  L1ActivitiesPanel,
  L1AppsBindingsPanel,
  L1GatewayPanel,
  L1ServicesPanel,
} from "./L1Panels.js";
import {
  joinContentPath,
  type ConsoleClientPort,
  type ConsoleEventsState,
  type ConsoleTabId,
  type ContentInspectResponse,
  type ContentListResponse,
  type ContentPreviewResponse,
  type ContentProbeResponse,
  type KernelOverviewResponse,
  type Process,
  type SessionReadLogsResult,
  type TrustEvaluateResponse,
  type TrustInspectResponse,
  type TrustListDecisionsResponse,
} from "./model.js";
import { computeBackoffDelayMs } from "./redact.js";

export interface ConsoleAppProps {
  readonly client: ConsoleClientPort;
  readonly pollIntervalMs?: number;
  readonly enableActivityWaitLoop?: boolean;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function parentContentPath(path: string): string {
  if (path === "/" || path.length === 0) return "/";
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return "/";
  return path.slice(0, idx);
}

function formatProcessState(process: Process): string {
  const { state } = process;
  if (state.kind === "exited") {
    if (state.exit.kind === "code") {
      return `exited (code ${String(state.exit.code)})`;
    }
    if (state.exit.kind === "signal") {
      return `exited (signal ${String(state.exit.signal)})`;
    }
    return `exited (${state.exit.kind})`;
  }
  return state.kind;
}

export function ConsoleApp({
  client,
  pollIntervalMs = 2_000,
  enableActivityWaitLoop = true,
}: ConsoleAppProps): ReactNode {
  const [activeTab, setActiveTab] = useState<ConsoleTabId>("kernel");

  // Kernel overview & events
  const [overview, setOverview] = useState<KernelOverviewResponse | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [eventsState, setEventsState] = useState<ConsoleEventsState | null>(
    null,
  );
  const lastVersionsRef = useRef({
    content: 0,
    sessions: 0,
    trust: 0,
    l1Services: 0,
    l1Activities: 0,
    l1Gateway: 0,
  });

  // Independent L1 tab refresh tokens
  const [servicesRefresh, setServicesRefresh] = useState(0);
  const [activitiesRefresh, setActivitiesRefresh] = useState(0);
  const [appsRefresh, setAppsRefresh] = useState(0);
  const [appsHeadCheckToken, setAppsHeadCheckToken] = useState(0);
  const [gatewayRefresh, setGatewayRefresh] = useState(0);

  // Content browser
  const [pinnedRoot, setPinnedRoot] = useState<string>("");
  const [rootDraft, setRootDraft] = useState<string>("");
  const [contentPath, setContentPath] = useState<string>("/");
  const [contentList, setContentList] = useState<ContentListResponse | null>(
    null,
  );
  const [contentInspect, setContentInspect] =
    useState<ContentInspectResponse | null>(null);
  const [contentPreview, setContentPreview] =
    useState<ContentPreviewResponse | null>(null);
  const [probeInput, setProbeInput] = useState<string>("");
  const [probeResult, setProbeResult] = useState<ContentProbeResponse | null>(
    null,
  );
  const [contentError, setContentError] = useState<string | null>(null);
  const [contentLoading, setContentLoading] = useState(false);

  // Sessions
  const [processes, setProcesses] = useState<readonly Process[]>([]);
  const [sessionsCursor, setSessionsCursor] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    null,
  );
  const [selectedProcess, setSelectedProcess] = useState<Process | null>(null);
  const [logsResult, setLogsResult] = useState<SessionReadLogsResult | null>(
    null,
  );
  const [logsBuffer, setLogsBuffer] = useState<string>("");
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [pendingAction, setPendingAction] = useState<{
    readonly kind: "stop" | "kill";
    readonly sessionId: string;
  } | null>(null);
  const [killConfirmed, setKillConfirmed] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  // Trust
  const [trustInspect, setTrustInspect] = useState<TrustInspectResponse | null>(
    null,
  );
  const [trustAppCid, setTrustAppCid] = useState<string>("");
  const [trustDeviceId, setTrustDeviceId] = useState<string>("");
  const [trustDecisions, setTrustDecisions] =
    useState<TrustListDecisionsResponse | null>(null);
  const [trustVerdict, setTrustVerdict] =
    useState<TrustEvaluateResponse | null>(null);
  const [trustError, setTrustError] = useState<string | null>(null);
  const [trustLoading, setTrustLoading] = useState(false);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const next = await client.kernelOverview();
      setOverview(next);
      setEventsState(next.events);
      setPinnedRoot((prev) => {
        if (prev.length === 0) {
          setRootDraft(next.info.headCid);
          return next.info.headCid;
        }
        return prev;
      });
      if (next.appCid) {
        setTrustAppCid((prev) => (prev.length === 0 ? next.appCid! : prev));
      }
      setTrustDeviceId((prev) =>
        prev.length === 0 ? next.info.deviceId : prev,
      );
    } catch (cause) {
      setOverviewError(errorMessage(cause));
    } finally {
      setOverviewLoading(false);
    }
  }, [client]);

  const loadContentDirectory = useCallback(
    async (
      root: string | null,
      path: string,
      after: string | null = null,
      append = false,
    ) => {
      setContentLoading(true);
      setContentError(null);
      try {
        const res = await client.contentBrowse({
          action: "list",
          root,
          path,
          after,
        });
        if (res.action !== "list") return;
        setPinnedRoot(res.root);
        setRootDraft(res.root);
        setContentPath(res.path);
        setContentList((prev) =>
          append && prev && prev.root === res.root && prev.path === res.path
            ? {
                ...res,
                entries: [...prev.entries, ...res.entries],
              }
            : res,
        );
      } catch (cause) {
        setContentError(errorMessage(cause));
      } finally {
        setContentLoading(false);
      }
    },
    [client],
  );

  const inspectContentPath = useCallback(
    async (root: string, path: string) => {
      setContentLoading(true);
      setContentError(null);
      setContentPreview(null);
      try {
        const res = await client.contentBrowse({
          action: "inspect",
          root,
          path,
        });
        if (res.action === "inspect") {
          setContentInspect(res);
        }
      } catch (cause) {
        setContentError(errorMessage(cause));
      } finally {
        setContentLoading(false);
      }
    },
    [client],
  );

  const previewContentPath = useCallback(
    async (root: string, path: string) => {
      setContentLoading(true);
      setContentError(null);
      try {
        const res = await client.contentBrowse({
          action: "preview",
          root,
          path,
        });
        if (res.action === "preview") {
          setContentPreview(res);
        }
      } catch (cause) {
        setContentError(errorMessage(cause));
      } finally {
        setContentLoading(false);
      }
    },
    [client],
  );

  const runProbe = useCallback(async () => {
    const cids = probeInput
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    if (cids.length === 0) return;
    setContentLoading(true);
    setContentError(null);
    try {
      const res = await client.contentBrowse({ action: "probe", cids });
      if (res.action === "probe") {
        setProbeResult(res);
      }
    } catch (cause) {
      setContentError(errorMessage(cause));
    } finally {
      setContentLoading(false);
    }
  }, [client, probeInput]);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const res = await client.sessionQuery({ action: "list" });
      if (res.action !== "list") return;
      setProcesses(res.processes);
      setSessionsCursor(res.cursor);
      setSelectedProcess((prev) =>
        prev
          ? (res.processes.find((p) => p.sessionId === prev.sessionId) ?? prev)
          : null,
      );
    } catch (cause) {
      setSessionsError(errorMessage(cause));
    } finally {
      setSessionsLoading(false);
    }
  }, [client]);

  const inspectSession = useCallback(
    async (sessionId: string) => {
      setSelectedSessionId(sessionId);
      setSessionsLoading(true);
      setSessionsError(null);
      try {
        const [inspected, logs] = await Promise.all([
          client.sessionQuery({ action: "inspect", sessionId }),
          client.sessionQuery({ action: "read_logs", sessionId, offset: null }),
        ]);
        if (inspected.action === "inspect") {
          setSelectedProcess(inspected.process);
          setSessionsCursor(inspected.cursor);
        }
        if (logs.action === "read_logs") {
          setLogsResult(logs);
          setLogsBuffer(logs.text);
        }
      } catch (cause) {
        setSessionsError(errorMessage(cause));
      } finally {
        setSessionsLoading(false);
      }
    },
    [client],
  );

  const loadMoreLogs = useCallback(async () => {
    if (!selectedSessionId || !logsResult) return;
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const next = await client.sessionQuery({
        action: "read_logs",
        sessionId: selectedSessionId,
        offset: logsResult.next,
      });
      if (next.action === "read_logs") {
        setLogsResult(next);
        setLogsBuffer((prev) =>
          next.gapDetected ? next.text : `${prev}${next.text}`,
        );
      }
    } catch (cause) {
      setSessionsError(errorMessage(cause));
    } finally {
      setSessionsLoading(false);
    }
  }, [client, logsResult, selectedSessionId]);

  const confirmSessionAction = useCallback(async () => {
    if (!pendingAction) return;
    setActionBusy(true);
    setSessionsError(null);
    try {
      const result =
        pendingAction.kind === "stop"
          ? await client.sessionStop({
              sessionId: pendingAction.sessionId,
              confirmSessionId: pendingAction.sessionId,
            })
          : await client.sessionKill({
              sessionId: pendingAction.sessionId,
              confirmSessionId: pendingAction.sessionId,
              confirmKill: true,
            });
      setSelectedProcess(result.snapshot.process);
      setSessionsCursor(result.snapshot.cursor);
      setPendingAction(null);
      setKillConfirmed(false);
      await loadSessions();
    } catch (cause) {
      setSessionsError(errorMessage(cause));
    } finally {
      setActionBusy(false);
    }
  }, [client, loadSessions, pendingAction]);

  const loadTrustInspect = useCallback(async () => {
    setTrustLoading(true);
    setTrustError(null);
    try {
      const res = await client.trustOverview({ action: "inspect" });
      if (res.action === "inspect") {
        setTrustInspect(res);
      }
    } catch (cause) {
      setTrustError(errorMessage(cause));
    } finally {
      setTrustLoading(false);
    }
  }, [client]);

  const loadTrustDecisions = useCallback(
    async (after: string | null = null, append = false) => {
      const appCid = trustAppCid.trim();
      if (appCid.length === 0) return;
      const deviceId = trustDeviceId.trim();
      setTrustLoading(true);
      setTrustError(null);
      try {
        const res = await client.trustOverview({
          action: "list_decisions",
          appCid,
          deviceId: deviceId.length > 0 ? deviceId : null,
          after,
        });
        if (res.action !== "list_decisions") return;
        setTrustDecisions((prev) =>
          append && prev
            ? {
                ...res,
                decisions: [...prev.decisions, ...res.decisions],
              }
            : res,
        );
      } catch (cause) {
        setTrustError(errorMessage(cause));
      } finally {
        setTrustLoading(false);
      }
    },
    [client, trustAppCid, trustDeviceId],
  );

  const runTrustEvaluate = useCallback(async () => {
    const appCid = trustAppCid.trim();
    const deviceId = trustDeviceId.trim();
    if (appCid.length === 0 || deviceId.length === 0) return;
    setTrustLoading(true);
    setTrustError(null);
    try {
      const res = await client.trustOverview({
        action: "evaluate",
        appCid,
        deviceId,
      });
      if (res.action === "evaluate") {
        setTrustVerdict(res);
      }
    } catch (cause) {
      setTrustError(errorMessage(cause));
    } finally {
      setTrustLoading(false);
    }
  }, [client, trustAppCid, trustDeviceId]);

  // Initial load
  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  // Load tab data when switching tabs
  useEffect(() => {
    if (activeTab === "content" && contentList === null) {
      void loadContentDirectory(pinnedRoot.length > 0 ? pinnedRoot : null, "/");
    } else if (activeTab === "sessions" && sessionsCursor === null) {
      void loadSessions();
    } else if (activeTab === "trust" && trustInspect === null) {
      void loadTrustInspect();
    }
  }, [
    activeTab,
    contentList,
    loadContentDirectory,
    loadSessions,
    loadTrustInspect,
    pinnedRoot,
    sessionsCursor,
    trustInspect,
  ]);

  // Event invalidation polling
  useEffect(() => {
    if (pollIntervalMs <= 0) return;
    const timer = setInterval(() => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void client
        .events()
        .then((next) => {
          setEventsState(next);
          const prev = lastVersionsRef.current;
          const contentChanged = next.contentVersion !== prev.content;
          const sessionsChanged = next.sessionsVersion !== prev.sessions;
          const trustChanged = next.trustVersion !== prev.trust;
          const l1ServicesChanged =
            (next.l1?.servicesVersion ?? 0) !== prev.l1Services;
          const l1ActivitiesChanged =
            (next.l1?.activitiesVersion ?? 0) !== prev.l1Activities;
          const l1GatewayChanged =
            (next.l1?.gatewayVersion ?? 0) !== prev.l1Gateway;
          lastVersionsRef.current = {
            content: next.contentVersion,
            sessions: next.sessionsVersion,
            trust: next.trustVersion,
            l1Services: next.l1?.servicesVersion ?? prev.l1Services,
            l1Activities: next.l1?.activitiesVersion ?? prev.l1Activities,
            l1Gateway: next.l1?.gatewayVersion ?? prev.l1Gateway,
          };
          if (contentChanged) {
            void loadOverview();
            if (activeTab === "apps") {
              // SSE recovery invalidates the version even if the head is unchanged.
              setAppsHeadCheckToken((n) => n + 1);
            }
          }
          if (sessionsChanged && activeTab === "sessions") {
            void loadSessions();
          }
          if (trustChanged && activeTab === "trust") {
            void loadTrustInspect();
          }
          if (l1ServicesChanged && activeTab === "services") {
            setServicesRefresh((n) => n + 1);
          }
          if (l1ActivitiesChanged && activeTab === "activities") {
            setActivitiesRefresh((n) => n + 1);
          }
          if (l1GatewayChanged && activeTab === "gateway") {
            setGatewayRefresh((n) => n + 1);
          }
        })
        .catch(() => {
          // Transient poll failure will surface on next explicit refresh.
        });
    }, pollIntervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [
    activeTab,
    client,
    loadOverview,
    loadSessions,
    loadTrustInspect,
    pollIntervalMs,
  ]);

  // Foreground backoff polling (5s -> 60s with +-20% jitter) for L1 tabs:
  // - Services/Activities/Gateway: Host `/v1/events` proxies Kernel SSE only
  //   (`packages/host/src/l1-host-api.ts`), so Host-only state changes remain
  //   uncovered even on healthy SSE.
  // - Apps & Bindings: Kernel SSE covers Content head updates when healthy, so
  //   activate foreground backoff head checks only while Kernel SSE is down or
  //   stale, and stop immediately once Kernel SSE recovers.
  const l1HostPollActive =
    (activeTab === "services" ||
      activeTab === "activities" ||
      activeTab === "gateway") &&
    pollIntervalMs > 0;
  const kernelSseDown =
    eventsState !== null && (!eventsState.connected || eventsState.stale);
  const appsFallbackPollActive =
    activeTab === "apps" && pollIntervalMs > 0 && kernelSseDown;
  const l1BackoffPollActive = l1HostPollActive || appsFallbackPollActive;

  useEffect(() => {
    if (!l1BackoffPollActive) return;
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (cancelled) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      const delay = computeBackoffDelayMs(attempt);
      attempt += 1;
      timer = setTimeout(() => {
        if (cancelled) return;
        if (activeTab === "services") {
          setServicesRefresh((n) => n + 1);
        } else if (activeTab === "activities") {
          setActivitiesRefresh((n) => n + 1);
        } else if (activeTab === "apps") {
          setAppsHeadCheckToken((n) => n + 1);
        } else {
          setGatewayRefresh((n) => n + 1);
        }
        scheduleNext();
      }, delay);
    };

    const onVisibilityChange = () => {
      if (
        !cancelled &&
        typeof document !== "undefined" &&
        document.visibilityState !== "hidden"
      ) {
        attempt = 0;
        if (timer) clearTimeout(timer);
        scheduleNext();
      } else if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    scheduleNext();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [activeTab, l1BackoffPollActive]);

  const switchRoot = useCallback(
    (nextRoot: string) => {
      const trimmed = nextRoot.trim();
      if (trimmed.length === 0) return;
      setContentInspect(null);
      setContentPreview(null);
      setContentList(null);
      void loadContentDirectory(trimmed, "/", null, false);
    },
    [loadContentDirectory],
  );

  return (
    <div className="console-shell" data-testid="system-console">
      <header className="console-header">
        <div className="console-title-group">
          <h1 className="console-title">IPAB System Console</h1>
          {overview && (
            <span className="console-badge" data-testid="abi-badge">
              ABI {overview.info.abiVersion}
            </span>
          )}
        </div>
        <div className="console-header-actions">
          {eventsState && (
            <span
              className={`console-stream-status ${
                eventsState.stale
                  ? "is-stale"
                  : eventsState.connected
                    ? "is-live"
                    : "is-idle"
              }`}
              data-testid="event-stream-status"
            >
              {eventsState.stale
                ? "Events stale (reconnecting)"
                : eventsState.connected
                  ? "Events live"
                  : "Events connecting"}
            </span>
          )}
          <button
            type="button"
            className="console-btn"
            onClick={() => {
              void loadOverview();
              if (activeTab === "sessions") void loadSessions();
              if (activeTab === "trust") void loadTrustInspect();
              if (activeTab === "content" && pinnedRoot) {
                void loadContentDirectory(pinnedRoot, contentPath);
              }
              if (activeTab === "services") setServicesRefresh((n) => n + 1);
              if (activeTab === "activities")
                setActivitiesRefresh((n) => n + 1);
              if (activeTab === "apps") setAppsRefresh((n) => n + 1);
              if (activeTab === "gateway") setGatewayRefresh((n) => n + 1);
            }}
          >
            Refresh
          </button>
        </div>
      </header>

      <nav className="console-tabs" role="tablist" aria-label="Console views">
        {(
          [
            ["kernel", "Kernel"],
            ["content", "Content"],
            ["sessions", "Sessions"],
            ["trust", "Trust"],
            ["services", "Services"],
            ["activities", "Activities"],
            ["apps", "Apps & Bindings"],
            ["gateway", "Gateway"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className={`console-tab ${activeTab === id ? "is-active" : ""}`}
            onClick={() => {
              setActiveTab(id);
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="console-main">
        {activeTab === "kernel" && (
          <section className="console-panel" aria-label="Kernel Overview">
            <div className="panel-header">
              <h2>Kernel Overview</h2>
              {overviewLoading && <span className="muted">Loading…</span>}
            </div>
            {overviewError && (
              <div className="console-alert is-error" role="alert">
                <strong>Kernel unreachable:</strong> {overviewError}
                <button
                  type="button"
                  className="console-btn"
                  onClick={() => {
                    void loadOverview();
                  }}
                >
                  Retry
                </button>
              </div>
            )}
            {overview && (
              <dl className="kv-grid" data-testid="kernel-info">
                <dt>Status</dt>
                <dd>Reachable</dd>
                <dt>ABI Version</dt>
                <dd className="mono">{overview.info.abiVersion}</dd>
                <dt>Implementation</dt>
                <dd className="mono">
                  {overview.info.implementation.name}@
                  {overview.info.implementation.version}
                </dd>
                <dt>Device ID</dt>
                <dd className="mono">{overview.info.deviceId}</dd>
                <dt>HEAD CID</dt>
                <dd className="mono">{overview.info.headCid}</dd>
                <dt>Cursor</dt>
                <dd className="mono">{overview.info.cursor}</dd>
                {overview.appCid && (
                  <>
                    <dt>Console App CID</dt>
                    <dd className="mono">{overview.appCid}</dd>
                  </>
                )}
              </dl>
            )}
          </section>
        )}

        {activeTab === "content" && (
          <section className="console-panel" aria-label="Content Browser">
            <div className="panel-header">
              <h2>Content Browser</h2>
              {contentLoading && <span className="muted">Loading…</span>}
            </div>
            <div className="toolbar">
              <label className="field-inline">
                <span>Pinned Root CID</span>
                <input
                  type="text"
                  className="mono"
                  value={rootDraft}
                  onChange={(e) => {
                    setRootDraft(e.target.value);
                  }}
                  aria-label="Pinned Root CID"
                />
              </label>
              <button
                type="button"
                className="console-btn"
                onClick={() => {
                  switchRoot(rootDraft);
                }}
              >
                Switch Root
              </button>
              {overview && overview.info.headCid !== pinnedRoot && (
                <button
                  type="button"
                  className="console-btn"
                  onClick={() => {
                    switchRoot(overview.info.headCid);
                  }}
                >
                  Use Current HEAD
                </button>
              )}
            </div>

            {contentError && (
              <div className="console-alert is-error" role="alert">
                {contentError}
              </div>
            )}

            <div className="path-bar">
              <button
                type="button"
                className="console-btn"
                disabled={contentPath === "/"}
                onClick={() => {
                  if (pinnedRoot) {
                    void loadContentDirectory(
                      pinnedRoot,
                      parentContentPath(contentPath),
                    );
                  }
                }}
              >
                Up
              </button>
              <span className="mono" data-testid="content-path">
                {contentPath}
              </span>
            </div>

            <div className="split-grid">
              <div>
                <table className="console-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Kind</th>
                      <th>CID</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contentList?.entries.map((entry) => {
                      const entryPath = joinContentPath(
                        contentPath,
                        entry.name,
                      );
                      return (
                        <tr key={`${entryPath}:${entry.cid}`}>
                          <td className="mono">{entry.name}</td>
                          <td>{entry.kind}</td>
                          <td className="mono truncate">{entry.cid}</td>
                          <td className="row-actions">
                            {entry.kind === "directory" && (
                              <button
                                type="button"
                                className="console-btn"
                                onClick={() => {
                                  void loadContentDirectory(
                                    pinnedRoot,
                                    entryPath,
                                  );
                                }}
                              >
                                Open
                              </button>
                            )}
                            <button
                              type="button"
                              className="console-btn"
                              onClick={() => {
                                void inspectContentPath(pinnedRoot, entryPath);
                              }}
                            >
                              Inspect
                            </button>
                            {entry.kind === "file" && (
                              <button
                                type="button"
                                className="console-btn"
                                onClick={() => {
                                  void previewContentPath(
                                    pinnedRoot,
                                    entryPath,
                                  );
                                }}
                              >
                                Preview
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {contentList && contentList.entries.length === 0 && (
                      <tr>
                        <td colSpan={4} className="muted">
                          Empty directory.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
                {contentList?.next && (
                  <button
                    type="button"
                    className="console-btn"
                    onClick={() => {
                      void loadContentDirectory(
                        pinnedRoot,
                        contentPath,
                        contentList.next,
                        true,
                      );
                    }}
                  >
                    Load More Entries
                  </button>
                )}
              </div>

              <div className="detail-card">
                <h3>Node Inspection &amp; Preview</h3>
                {contentInspect ? (
                  <dl className="kv-grid">
                    <dt>Path</dt>
                    <dd className="mono">{contentInspect.path}</dd>
                    <dt>CID</dt>
                    <dd className="mono">{contentInspect.cid}</dd>
                    <dt>Kind</dt>
                    <dd>{contentInspect.node.kind}</dd>
                    {contentInspect.node.kind === "file" && (
                      <>
                        <dt>Size</dt>
                        <dd className="mono">{contentInspect.node.size}</dd>
                      </>
                    )}
                  </dl>
                ) : (
                  <p className="muted">Select an entry to inspect.</p>
                )}

                {contentPreview && (
                  <div className="preview-box" data-testid="content-preview">
                    <div className="muted">
                      {contentPreview.preview.kind === "text"
                        ? "Plain Text Preview"
                        : "Binary Summary"}{" "}
                      ({String(contentPreview.preview.bytesRead)} bytes
                      {contentPreview.preview.truncated ? ", truncated" : ""})
                    </div>
                    <pre className="console-pre">
                      {contentPreview.preview.kind === "text"
                        ? contentPreview.preview.text
                        : contentPreview.preview.hexPreview}
                    </pre>
                  </div>
                )}

                <div className="probe-section">
                  <h4>CID Availability Probe</h4>
                  <div className="toolbar">
                    <input
                      type="text"
                      className="mono"
                      placeholder="Enter CIDs separated by space or comma"
                      value={probeInput}
                      onChange={(e) => {
                        setProbeInput(e.target.value);
                      }}
                      aria-label="Probe CIDs"
                    />
                    <button
                      type="button"
                      className="console-btn"
                      onClick={() => {
                        void runProbe();
                      }}
                    >
                      Probe
                    </button>
                  </div>
                  {probeResult && (
                    <ul className="probe-list" data-testid="probe-results">
                      {probeResult.items.map((item) => (
                        <li key={item.cid} className="mono">
                          {item.cid}: <strong>{item.state}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          </section>
        )}

        {activeTab === "sessions" && (
          <section className="console-panel" aria-label="Sessions">
            <div className="panel-header">
              <h2>Sessions</h2>
              {sessionsLoading && <span className="muted">Loading…</span>}
            </div>
            {sessionsError && (
              <div className="console-alert is-error" role="alert">
                {sessionsError}
              </div>
            )}

            <div className="split-grid">
              <div>
                <table className="console-table">
                  <thead>
                    <tr>
                      <th>Session ID</th>
                      <th>App CID</th>
                      <th>State</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {processes.map((proc) => {
                      const isExited = proc.state.kind === "exited";
                      return (
                        <tr
                          key={proc.sessionId}
                          className={
                            selectedSessionId === proc.sessionId
                              ? "is-selected"
                              : ""
                          }
                        >
                          <td className="mono">{proc.sessionId}</td>
                          <td className="mono truncate">{proc.appCid}</td>
                          <td>{formatProcessState(proc)}</td>
                          <td className="row-actions">
                            <button
                              type="button"
                              className="console-btn"
                              onClick={() => {
                                void inspectSession(proc.sessionId);
                              }}
                            >
                              Inspect
                            </button>
                            <button
                              type="button"
                              className="console-btn is-warn"
                              disabled={isExited}
                              onClick={() => {
                                setPendingAction({
                                  kind: "stop",
                                  sessionId: proc.sessionId,
                                });
                              }}
                            >
                              Stop
                            </button>
                            <button
                              type="button"
                              className="console-btn is-danger"
                              disabled={isExited}
                              onClick={() => {
                                setKillConfirmed(false);
                                setPendingAction({
                                  kind: "kill",
                                  sessionId: proc.sessionId,
                                });
                              }}
                            >
                              Kill
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {processes.length === 0 && (
                      <tr>
                        <td colSpan={4} className="muted">
                          No sessions reported.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="detail-card">
                <h3>Session Details &amp; Logs</h3>
                {selectedProcess ? (
                  <>
                    <dl className="kv-grid">
                      <dt>Session ID</dt>
                      <dd className="mono">{selectedProcess.sessionId}</dd>
                      <dt>App CID</dt>
                      <dd className="mono">{selectedProcess.appCid}</dd>
                      <dt>State</dt>
                      <dd>{formatProcessState(selectedProcess)}</dd>
                      <dt>Started</dt>
                      <dd className="mono">{selectedProcess.startedAt}</dd>
                    </dl>
                    {logsResult && (
                      <div data-testid="session-logs">
                        {logsResult.gapDetected && (
                          <div className="console-alert is-warn" role="status">
                            Log ring-buffer gap detected; resumed from offset{" "}
                            {logsResult.first}.
                          </div>
                        )}
                        <div className="muted mono">
                          range: [{logsResult.first}, {logsResult.next}) / end{" "}
                          {logsResult.end}
                        </div>
                        <pre className="console-pre">
                          {logsBuffer || "(no logs)"}
                        </pre>
                        {logsResult.hasMore && (
                          <button
                            type="button"
                            className="console-btn"
                            onClick={() => {
                              void loadMoreLogs();
                            }}
                          >
                            Load More Logs
                          </button>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="muted">Select a session to inspect logs.</p>
                )}
              </div>
            </div>

            {pendingAction && (
              <div
                className="confirm-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={
                  pendingAction.kind === "stop"
                    ? "Confirm Session Stop"
                    : "Confirm Session Kill"
                }
              >
                <h3>
                  {pendingAction.kind === "stop"
                    ? "Confirm Graceful Stop"
                    : "Confirm Force Kill"}
                </h3>
                <p>
                  Target session:{" "}
                  <strong className="mono">{pendingAction.sessionId}</strong>
                </p>
                {pendingAction.kind === "kill" && (
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={killConfirmed}
                      onChange={(e) => {
                        setKillConfirmed(e.target.checked);
                      }}
                    />
                    <span>
                      I understand force kill terminates the process
                      immediately.
                    </span>
                  </label>
                )}
                <div className="row-actions">
                  <button
                    type="button"
                    className="console-btn"
                    disabled={actionBusy}
                    onClick={() => {
                      setPendingAction(null);
                      setKillConfirmed(false);
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className={`console-btn ${
                      pendingAction.kind === "kill" ? "is-danger" : "is-warn"
                    }`}
                    disabled={
                      actionBusy ||
                      (pendingAction.kind === "kill" && !killConfirmed)
                    }
                    onClick={() => {
                      void confirmSessionAction();
                    }}
                  >
                    {pendingAction.kind === "stop"
                      ? "Confirm Stop"
                      : "Confirm Kill"}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {activeTab === "trust" && (
          <section className="console-panel" aria-label="Trust Overview">
            <div className="panel-header">
              <h2>Trust Overview (Read-Only)</h2>
              {trustLoading && <span className="muted">Loading…</span>}
            </div>
            {trustError && (
              <div className="console-alert is-error" role="alert">
                {trustError}
              </div>
            )}
            {trustInspect && (
              <div className="detail-card" data-testid="trust-authority">
                <h3>Authority &amp; Roster</h3>
                <dl className="kv-grid">
                  <dt>Root Key</dt>
                  <dd className="mono">{trustInspect.authority.root}</dd>
                  <dt>Generation</dt>
                  <dd className="mono">{trustInspect.authority.generation}</dd>
                  <dt>Epoch</dt>
                  <dd className="mono">{trustInspect.authority.epoch}</dd>
                  <dt>Local Device</dt>
                  <dd className="mono">{trustInspect.localDeviceId}</dd>
                </dl>

                {trustInspect.roster.status === "not_installed" && (
                  <p className="muted">No roster installed.</p>
                )}
                {trustInspect.roster.status === "parse_error" && (
                  <div className="console-alert is-error" role="alert">
                    Roster JWS parse error: {trustInspect.roster.error}
                  </div>
                )}
                {trustInspect.roster.status === "parsed" && (
                  <ul className="probe-list" data-testid="roster-members">
                    {trustInspect.roster.members.map((member) => (
                      <li key={member.deviceId} className="mono">
                        {member.deviceId}
                        {member.isLocalDevice && (
                          <span className="console-badge">local device</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="detail-card">
              <h3>Decision Evidence &amp; Evaluation</h3>
              <p className="muted">
                Paginated trust decision evidence (not a full member table).
              </p>
              <div className="toolbar">
                <input
                  type="text"
                  className="mono"
                  placeholder="App CID"
                  value={trustAppCid}
                  onChange={(e) => {
                    setTrustAppCid(e.target.value);
                  }}
                  aria-label="Trust App CID"
                />
                <input
                  type="text"
                  className="mono"
                  placeholder="Device ID (optional for list, required for evaluate)"
                  value={trustDeviceId}
                  onChange={(e) => {
                    setTrustDeviceId(e.target.value);
                  }}
                  aria-label="Trust Device ID"
                />
                <button
                  type="button"
                  className="console-btn"
                  onClick={() => {
                    void loadTrustDecisions(null, false);
                  }}
                >
                  List Decisions
                </button>
                <button
                  type="button"
                  className="console-btn"
                  onClick={() => {
                    void runTrustEvaluate();
                  }}
                >
                  Evaluate
                </button>
              </div>

              {trustVerdict && (
                <div className="console-alert" data-testid="trust-verdict">
                  Verdict for{" "}
                  <span className="mono">{trustVerdict.appCid}</span>:{" "}
                  <strong>
                    {trustVerdict.verdict.trusted ? "trusted" : "untrusted"}
                  </strong>{" "}
                  <span className="muted mono">
                    (epoch {trustVerdict.verdict.epoch}, barrier{" "}
                    {trustVerdict.verdict.barrier})
                  </span>
                </div>
              )}

              {trustDecisions && (
                <div data-testid="trust-decisions">
                  <div className="muted mono">
                    epoch {trustDecisions.epoch} / revision{" "}
                    {trustDecisions.revision}
                  </div>
                  <ul className="probe-list">
                    {trustDecisions.decisions.map((item, idx) => (
                      <li key={idx} className="mono">
                        {item.status === "parsed"
                          ? `${item.decision.action} counter=${item.decision.counter} kid=${item.kid}`
                          : `parse_error: ${item.error}`}
                      </li>
                    ))}
                    {trustDecisions.decisions.length === 0 && (
                      <li className="muted">No decision records found.</li>
                    )}
                  </ul>
                  {trustDecisions.next && (
                    <button
                      type="button"
                      className="console-btn"
                      onClick={() => {
                        void loadTrustDecisions(trustDecisions.next, true);
                      }}
                    >
                      Load More Decisions
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        {activeTab === "services" && (
          <L1ServicesPanel
            client={client}
            refreshToken={servicesRefresh}
            l1Events={eventsState?.l1 ?? null}
            hostPollingActive={l1HostPollActive}
          />
        )}

        {activeTab === "activities" && (
          <L1ActivitiesPanel
            client={client}
            refreshToken={activitiesRefresh}
            l1Events={eventsState?.l1 ?? null}
            hostPollingActive={l1HostPollActive}
            enableWaitLoop={enableActivityWaitLoop}
          />
        )}

        {activeTab === "apps" && (
          <L1AppsBindingsPanel
            client={client}
            refreshToken={appsRefresh}
            headCheckToken={appsHeadCheckToken}
            fallbackPollingActive={appsFallbackPollActive}
          />
        )}

        {activeTab === "gateway" && (
          <L1GatewayPanel
            client={client}
            refreshToken={gatewayRefresh}
            l1Events={eventsState?.l1 ?? null}
            hostPollingActive={l1HostPollActive}
          />
        )}
      </main>
    </div>
  );
}
