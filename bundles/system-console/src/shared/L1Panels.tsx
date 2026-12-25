import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ConsoleClientPort,
  L1ActivitiesResponse,
  L1ActivityDetailDto,
  L1ActivityEventSummaryDto,
  L1ActivitySummaryDto,
  L1AppsBindingsResponse,
  L1EventsState,
  L1HostStatusResponseDto,
  L1NoteHistoryEntryDto,
  L1ServiceDetailDto,
  L1ServiceSummaryDto,
  ModuleStatus,
} from "./model.js";

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function StatusPill({
  status,
  label,
}: {
  readonly status: ModuleStatus;
  readonly label?: string;
}): ReactNode {
  return (
    <span
      className={`status-pill is-${status}`}
      data-testid="module-status-pill"
    >
      {label ?? status}
    </span>
  );
}

function HostPollingIndicator({
  l1Events,
  hostPollingActive,
}: {
  readonly l1Events: L1EventsState | null;
  readonly hostPollingActive: boolean;
}): ReactNode {
  if (!hostPollingActive) return null;
  const kernelSseHealthy = Boolean(l1Events?.connected && !l1Events.stale);
  return (
    <span
      className="tag-pill"
      data-testid="l1-host-polling-indicator"
      data-poll-mode={
        kernelSseHealthy ? "uncovered-host-backoff" : "sse-fallback"
      }
      title="Host /v1/events proxies Kernel SSE only; foreground backoff polling refreshes uncovered Host-only state."
    >
      {kernelSseHealthy
        ? "Kernel SSE + Host Backoff Poll (5–60s)"
        : "Host Backoff Poll (5–60s)"}
    </span>
  );
}

function computeWaitRetryDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const base = Math.min(1_000 * 2 ** safeAttempt, 30_000);
  const jitter = 0.8 + 0.4 * Math.random();
  return Math.round(Math.min(30_000, Math.max(1_000, base * jitter)));
}

export interface L1ServicesPanelProps {
  readonly client: ConsoleClientPort;
  readonly refreshToken: number;
  readonly l1Events: L1EventsState | null;
  readonly hostPollingActive?: boolean;
}

export function L1ServicesPanel({
  client,
  refreshToken,
  l1Events,
  hostPollingActive = false,
}: L1ServicesPanelProps): ReactNode {
  const [status, setStatus] = useState<ModuleStatus>("loading");
  const [unavailableReason, setUnavailableReason] = useState<string | null>(
    null,
  );
  const [services, setServices] = useState<readonly L1ServiceSummaryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<L1ServiceDetailDto | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const listReqId = useRef(0);
  const detailReqId = useRef(0);

  const loadList = useCallback(
    async (offset = 0, append = false) => {
      const reqId = ++listReqId.current;
      if (!append)
        setStatus((prev) => (prev === "ready" ? "ready" : "loading"));
      setUnavailableReason(null);
      try {
        const res = await client.l1Services({ action: "list", offset });
        if (reqId !== listReqId.current) return;
        if (res.action !== "list") return;
        setCheckedAt(res.checkedAt);
        if (!res.available) {
          setStatus("unavailable");
          setUnavailableReason(res.reason);
          setServices([]);
          setTotal(0);
          setHasMore(false);
          return;
        }
        setServices((prev) =>
          append ? [...prev, ...res.services] : res.services,
        );
        setTotal(res.total);
        setHasMore(res.hasMore);
        setStatus(
          res.total === 0 ? "empty" : l1Events?.stale ? "stale" : "ready",
        );
      } catch (cause) {
        if (reqId !== listReqId.current) return;
        setStatus("unavailable");
        setUnavailableReason(errorMessage(cause));
      }
    },
    [client, l1Events?.stale],
  );

  const inspectService = useCallback(
    async (serviceId: string) => {
      const reqId = ++detailReqId.current;
      setSelectedId(serviceId);
      setDetailError(null);
      try {
        const res = await client.l1Services({ action: "inspect", serviceId });
        if (reqId !== detailReqId.current) return;
        if (res.action !== "inspect") return;
        if (!res.available) {
          setDetail(null);
          setDetailError(res.reason);
          return;
        }
        setDetail(res.service);
      } catch (cause) {
        if (reqId !== detailReqId.current) return;
        setDetailError(errorMessage(cause));
      }
    },
    [client],
  );

  useEffect(() => {
    void loadList(0, false);
  }, [loadList, refreshToken]);

  useEffect(() => {
    if (selectedId) {
      void inspectService(selectedId);
    }
  }, [inspectService, refreshToken, selectedId]);

  const effectiveStatus: ModuleStatus =
    status === "ready" && l1Events?.stale ? "stale" : status;

  return (
    <section
      className="console-panel"
      aria-label="L1 Services"
      data-testid="l1-services-panel"
    >
      <div className="panel-header">
        <div className="panel-title-row">
          <h2>Services</h2>
          <span className="readonly-badge">Read-Only</span>
          <StatusPill status={effectiveStatus} />
          <HostPollingIndicator
            l1Events={l1Events}
            hostPollingActive={hostPollingActive}
          />
        </div>
        <div className="panel-actions">
          {checkedAt && <span className="muted mono">Checked {checkedAt}</span>}
          <button
            type="button"
            className="console-btn"
            onClick={() => {
              void loadList(0, false);
            }}
          >
            Refresh Services
          </button>
        </div>
      </div>

      {effectiveStatus === "unavailable" && (
        <div
          className="console-alert is-warn"
          role="status"
          data-testid="services-unavailable"
        >
          <strong>L1 Host unavailable:</strong>{" "}
          {unavailableReason ?? "Could not reach local L1 Host."}
          <button
            type="button"
            className="console-btn"
            onClick={() => {
              void loadList(0, false);
            }}
          >
            Retry
          </button>
        </div>
      )}

      {effectiveStatus === "empty" && (
        <p className="muted" data-testid="services-empty">
          No registered L1 services.
        </p>
      )}

      {services.length > 0 && (
        <div className="split-grid">
          <div>
            <table className="console-table" data-testid="services-table">
              <thead>
                <tr>
                  <th>Service</th>
                  <th>Desired</th>
                  <th>Runtime</th>
                  <th>Auth</th>
                  <th>Failures / Restarts</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {services.map((svc) => (
                  <tr
                    key={svc.serviceId}
                    className={
                      selectedId === svc.serviceId ? "is-selected" : ""
                    }
                  >
                    <td className="mono">{svc.serviceId}</td>
                    <td>
                      {svc.enabled ? svc.desired : `${svc.desired} (disabled)`}
                    </td>
                    <td>{svc.runtimeStatus}</td>
                    <td>{svc.authorized ? "authorized" : "unauthorized"}</td>
                    <td className="mono">
                      {String(svc.consecutiveFailures)} /{" "}
                      {String(svc.totalRestarts)}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="console-btn"
                        onClick={() => {
                          void inspectService(svc.serviceId);
                        }}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="toolbar">
              <span className="muted">
                Showing {String(services.length)} of {String(total)}
              </span>
              {hasMore && (
                <button
                  type="button"
                  className="console-btn"
                  onClick={() => {
                    void loadList(services.length, true);
                  }}
                >
                  Load More Services
                </button>
              )}
            </div>
          </div>

          <div className="detail-card" data-testid="service-detail">
            <h3>Service Detail</h3>
            {detailError && (
              <div className="console-alert is-error" role="alert">
                {detailError}
              </div>
            )}
            {detail ? (
              <dl className="kv-grid">
                <dt>Service ID</dt>
                <dd className="mono">{detail.serviceId}</dd>
                <dt>App CID</dt>
                <dd className="mono">{detail.appCid}</dd>
                <dt>Enabled / Desired</dt>
                <dd>
                  {detail.enabled ? "enabled" : "disabled"} / {detail.desired}
                </dd>
                <dt>Authorization</dt>
                <dd>
                  {detail.activeGrant
                    ? `${detail.activeGrant.active ? "active" : "revoked"} (epoch ${detail.activeGrant.approvedEpoch})`
                    : "none"}
                </dd>
                <dt>Runtime Status</dt>
                <dd>{detail.runtimeStatus}</dd>
                <dt>Restart Policy</dt>
                <dd className="mono">{detail.restartPolicy}</dd>
                <dt>Consecutive Failures</dt>
                <dd className="mono">{String(detail.consecutiveFailures)}</dd>
                <dt>Total Restarts</dt>
                <dd className="mono">{String(detail.totalRestarts)}</dd>
                {detail.nextRetryAt && (
                  <>
                    <dt>Next Retry</dt>
                    <dd className="mono">{detail.nextRetryAt}</dd>
                  </>
                )}
                {detail.lastError && (
                  <>
                    <dt>Last Error</dt>
                    <dd className="mono">
                      {detail.lastError}
                      {detail.lastErrorTruncated ? " (truncated)" : ""}
                    </dd>
                  </>
                )}
                {detail.activeRun && (
                  <>
                    <dt>Active Run</dt>
                    <dd className="mono">
                      {detail.activeRun.runId} ({detail.activeRun.status}
                      {detail.activeRun.sessionId
                        ? `, session ${detail.activeRun.sessionId}`
                        : ""}
                      )
                    </dd>
                  </>
                )}
              </dl>
            ) : (
              <p className="muted">Select a service to inspect.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export interface L1ActivitiesPanelProps {
  readonly client: ConsoleClientPort;
  readonly refreshToken: number;
  readonly l1Events: L1EventsState | null;
  readonly hostPollingActive?: boolean;
  readonly enableWaitLoop?: boolean;
}

export function L1ActivitiesPanel({
  client,
  refreshToken,
  l1Events,
  hostPollingActive = false,
  enableWaitLoop = true,
}: L1ActivitiesPanelProps): ReactNode {
  const [status, setStatus] = useState<ModuleStatus>("loading");
  const [unavailableReason, setUnavailableReason] = useState<string | null>(
    null,
  );
  const [activities, setActivities] = useState<readonly L1ActivitySummaryDto[]>(
    [],
  );
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<L1ActivityDetailDto | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [noteHistory, setNoteHistory] = useState<
    readonly L1NoteHistoryEntryDto[]
  >([]);
  const [noteHistoryTotal, setNoteHistoryTotal] = useState(0);
  const [noteHistoryHasMore, setNoteHistoryHasMore] = useState(false);
  const [logsState, setLogsState] = useState<Extract<
    L1ActivitiesResponse,
    { readonly action: "read_logs"; readonly available: true }
  > | null>(null);
  const [logsBuffer, setLogsBuffer] = useState<string>("");
  const [recentEvents, setRecentEvents] = useState<
    readonly L1ActivityEventSummaryDto[]
  >([]);
  const [waitTerminated, setWaitTerminated] = useState(false);
  const [waitGapNotice, setWaitGapNotice] = useState<string | null>(null);

  const listReqId = useRef(0);
  const detailReqId = useRef(0);
  const selectedIdRef = useRef<string | null>(null);
  const waitCursorRef = useRef<
    Map<string, { readonly afterSeq: number; readonly snapshotTail?: number }>
  >(new Map());

  const loadList = useCallback(
    async (offset = 0, append = false) => {
      const reqId = ++listReqId.current;
      if (!append)
        setStatus((prev) => (prev === "ready" ? "ready" : "loading"));
      setUnavailableReason(null);
      try {
        const res = await client.l1Activities({ action: "list", offset });
        if (reqId !== listReqId.current) return;
        if (res.action !== "list") return;
        setCheckedAt(res.checkedAt);
        if (!res.available) {
          setStatus("unavailable");
          setUnavailableReason(res.reason);
          setActivities([]);
          setTotal(0);
          setHasMore(false);
          return;
        }
        setActivities((prev) =>
          append ? [...prev, ...res.activities] : res.activities,
        );
        setTotal(res.total);
        setHasMore(res.hasMore);
        setStatus(
          res.total === 0 ? "empty" : l1Events?.stale ? "stale" : "ready",
        );
      } catch (cause) {
        if (reqId !== listReqId.current) return;
        setStatus("unavailable");
        setUnavailableReason(errorMessage(cause));
      }
    },
    [client, l1Events?.stale],
  );

  const inspectActivity = useCallback(
    async (activityId: string, resetLogs = true) => {
      const reqId = ++detailReqId.current;
      selectedIdRef.current = activityId;
      setSelectedId(activityId);
      setDetailError(null);
      if (resetLogs) {
        setWaitTerminated(false);
        setWaitGapNotice(null);
        setRecentEvents([]);
      }
      try {
        const [inspected, history, logs] = await Promise.all([
          client.l1Activities({ action: "inspect", activityId }),
          client.l1Activities({
            action: "note_history",
            activityId,
            offset: 0,
          }),
          client.l1Activities({
            action: "read_logs",
            activityId,
            offset: null,
          }),
        ]);
        if (reqId !== detailReqId.current) return;
        if (inspected.action === "inspect") {
          if (!inspected.available) {
            setDetail(null);
            setDetailError(inspected.reason);
          } else {
            setDetail(inspected.activity);
          }
        }
        if (history.action === "note_history" && history.available) {
          setNoteHistory(history.entries);
          setNoteHistoryTotal(history.total);
          setNoteHistoryHasMore(history.hasMore);
        } else {
          setNoteHistory([]);
          setNoteHistoryTotal(0);
          setNoteHistoryHasMore(false);
        }
        if (logs.action === "read_logs" && logs.available) {
          setLogsState(logs);
          setLogsBuffer(logs.text);
        } else {
          setLogsState(null);
          setLogsBuffer("");
        }
      } catch (cause) {
        if (reqId !== detailReqId.current) return;
        setDetailError(errorMessage(cause));
      }
    },
    [client],
  );

  const loadMoreNoteHistory = useCallback(async () => {
    const activityId = selectedId;
    if (!activityId) return;
    const gen = detailReqId.current;
    try {
      const res = await client.l1Activities({
        action: "note_history",
        activityId,
        offset: noteHistory.length,
      });
      if (gen !== detailReqId.current || selectedIdRef.current !== activityId) {
        return;
      }
      if (res.action === "note_history" && res.available) {
        setNoteHistory((prev) => [...prev, ...res.entries]);
        setNoteHistoryTotal(res.total);
        setNoteHistoryHasMore(res.hasMore);
      }
    } catch (cause) {
      if (gen !== detailReqId.current || selectedIdRef.current !== activityId) {
        return;
      }
      setDetailError(errorMessage(cause));
    }
  }, [client, noteHistory.length, selectedId]);

  const loadMoreLogs = useCallback(async () => {
    const activityId = selectedId;
    if (!activityId || !logsState) return;
    const gen = detailReqId.current;
    try {
      const next = await client.l1Activities({
        action: "read_logs",
        activityId,
        offset: logsState.next,
      });
      if (gen !== detailReqId.current || selectedIdRef.current !== activityId) {
        return;
      }
      if (next.action === "read_logs" && next.available) {
        setLogsState(next);
        setLogsBuffer((prev) =>
          next.gapDetected ? next.text : `${prev}${next.text}`,
        );
      }
    } catch (cause) {
      if (gen !== detailReqId.current || selectedIdRef.current !== activityId) {
        return;
      }
      setDetailError(errorMessage(cause));
    }
  }, [client, logsState, selectedId]);

  useEffect(() => {
    void loadList(0, false);
  }, [loadList, refreshToken]);

  useEffect(() => {
    if (selectedId) {
      void inspectActivity(selectedId, false);
    }
  }, [inspectActivity, refreshToken, selectedId]);

  // Independent read-only activityWait loop per selected (activityId, seq, snapshotTail)
  useEffect(() => {
    if (!enableWaitLoop || !selectedId || waitTerminated) return;
    const activityId = selectedId;
    let cancelled = false;
    const isCancelled = (): boolean => cancelled;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let errorAttempt = 0;

    const scheduleStep = (delayMs: number) => {
      if (isCancelled()) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      timer = setTimeout(() => {
        void step();
      }, delayMs);
    };

    const step = async () => {
      if (isCancelled()) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      const cursor = waitCursorRef.current.get(activityId);
      try {
        const res = await client.l1Activities({
          action: "wait",
          activityId,
          ...(cursor !== undefined ? { afterSeq: cursor.afterSeq } : {}),
          ...(cursor?.snapshotTail !== undefined
            ? { snapshotTail: cursor.snapshotTail }
            : {}),
          timeoutMs: 2_000,
        });
        if (isCancelled()) return;
        if (res.action !== "wait") return;
        if (!res.available) {
          const delay = computeWaitRetryDelayMs(errorAttempt);
          errorAttempt += 1;
          scheduleStep(delay);
          return;
        }

        errorAttempt = 0;
        if (res.gapDetected) {
          waitCursorRef.current.delete(activityId);
          setWaitGapNotice(
            res.reason
              ? `Activity event cursor gap detected (${res.reason}); resyncing snapshot.`
              : "Activity event cursor gap detected; resyncing snapshot.",
          );
          if (res.events.length > 0) {
            setRecentEvents((prev) => {
              const seen = new Set<number>();
              const merged: L1ActivityEventSummaryDto[] = [];
              for (const ev of [...res.events, ...prev]) {
                if (seen.has(ev.seq)) continue;
                seen.add(ev.seq);
                merged.push(ev);
              }
              return merged.slice(0, 25);
            });
          }
          void inspectActivity(activityId, false);
          if (res.terminated) {
            setWaitTerminated(true);
            return;
          }
          scheduleStep(250);
          return;
        }

        waitCursorRef.current.set(
          activityId,
          res.hasMore
            ? { afterSeq: res.nextSeq, snapshotTail: res.snapshotTail }
            : { afterSeq: res.nextSeq },
        );
        if (res.events.length > 0) {
          setRecentEvents((prev) => {
            const seen = new Set<number>();
            const merged: L1ActivityEventSummaryDto[] = [];
            for (const ev of [...res.events, ...prev]) {
              if (seen.has(ev.seq)) continue;
              seen.add(ev.seq);
              merged.push(ev);
            }
            return merged.slice(0, 25);
          });
          void inspectActivity(activityId, false);
        }
        if (res.terminated && !res.hasMore) {
          setWaitTerminated(true);
          return;
        }
        scheduleStep(res.hasMore ? 0 : 250);
      } catch (cause) {
        if (isCancelled()) return;
        const msg = errorMessage(cause);
        if (msg.includes("NOT_FOUND") || msg.includes("ACTIVITY_NOT_FOUND")) {
          setWaitTerminated(true);
          return;
        }
        const delay = computeWaitRetryDelayMs(errorAttempt);
        errorAttempt += 1;
        scheduleStep(delay);
      }
    };

    const onVisibilityChange = () => {
      if (
        !cancelled &&
        typeof document !== "undefined" &&
        document.visibilityState !== "hidden"
      ) {
        errorAttempt = 0;
        if (timer) clearTimeout(timer);
        void step();
      } else if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    void step();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [client, enableWaitLoop, inspectActivity, selectedId, waitTerminated]);

  const effectiveStatus: ModuleStatus =
    status === "ready" && l1Events?.stale ? "stale" : status;

  return (
    <section
      className="console-panel"
      aria-label="L1 Activities and Notes"
      data-testid="l1-activities-panel"
    >
      <div className="panel-header">
        <div className="panel-title-row">
          <h2>Activities &amp; Handoff Notes</h2>
          <span className="readonly-badge">Read-Only</span>
          <StatusPill status={effectiveStatus} />
          <HostPollingIndicator
            l1Events={l1Events}
            hostPollingActive={hostPollingActive}
          />
        </div>
        <div className="panel-actions">
          {checkedAt && <span className="muted mono">Checked {checkedAt}</span>}
          <button
            type="button"
            className="console-btn"
            onClick={() => {
              void loadList(0, false);
            }}
          >
            Refresh Activities
          </button>
        </div>
      </div>

      {effectiveStatus === "unavailable" && (
        <div
          className="console-alert is-warn"
          role="status"
          data-testid="activities-unavailable"
        >
          <strong>L1 Host unavailable:</strong>{" "}
          {unavailableReason ?? "Could not reach local L1 Host."}
          <button
            type="button"
            className="console-btn"
            onClick={() => {
              void loadList(0, false);
            }}
          >
            Retry
          </button>
        </div>
      )}

      {effectiveStatus === "empty" && (
        <p className="muted" data-testid="activities-empty">
          No L1 activities recorded.
        </p>
      )}

      {activities.length > 0 && (
        <div className="split-grid">
          <div>
            <table className="console-table" data-testid="activities-table">
              <thead>
                <tr>
                  <th>Activity</th>
                  <th>Lifecycle</th>
                  <th>Process / Link / Op</th>
                  <th>Attachments</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {activities.map((act) => (
                  <tr
                    key={act.activityId}
                    className={
                      selectedId === act.activityId ? "is-selected" : ""
                    }
                  >
                    <td className="mono truncate">{act.activityId}</td>
                    <td>{act.lifecycle}</td>
                    <td className="mono">
                      {act.processState} / {act.linkState} /{" "}
                      {act.operationState}
                    </td>
                    <td className="mono">{String(act.attachmentCount)}</td>
                    <td>
                      <button
                        type="button"
                        className="console-btn"
                        onClick={() => {
                          void inspectActivity(act.activityId, true);
                        }}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="toolbar">
              <span className="muted">
                Showing {String(activities.length)} of {String(total)}
              </span>
              {hasMore && (
                <button
                  type="button"
                  className="console-btn"
                  onClick={() => {
                    void loadList(activities.length, true);
                  }}
                >
                  Load More Activities
                </button>
              )}
            </div>
          </div>

          <div className="detail-card" data-testid="activity-detail">
            <h3>Activity Detail &amp; Handoff Note</h3>
            {detailError && (
              <div className="console-alert is-error" role="alert">
                {detailError}
              </div>
            )}
            {detail ? (
              <>
                <dl className="kv-grid">
                  <dt>Activity ID</dt>
                  <dd className="mono">{detail.activityId}</dd>
                  <dt>App CID</dt>
                  <dd className="mono">{detail.appCid}</dd>
                  <dt>Lifecycle</dt>
                  <dd>{detail.lifecycle}</dd>
                  <dt>Process / Link / Op</dt>
                  <dd className="mono">
                    {detail.processState} / {detail.linkState} /{" "}
                    {detail.operationState}
                  </dd>
                  <dt>Attachments</dt>
                  <dd>{String(detail.attachments.length)}</dd>
                </dl>

                {detail.attachments.length > 0 && (
                  <div className="sub-section">
                    <h4>Active Attachments (Leases)</h4>
                    <table className="console-table">
                      <thead>
                        <tr>
                          <th>Participant</th>
                          <th>Lease Expires</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.attachments.map((att) => (
                          <tr key={att.attachmentId}>
                            <td className="mono">{att.participantId}</td>
                            <td className="mono">{att.expiresAt}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div
                  className="sub-section"
                  data-testid="activity-note-section"
                >
                  <h4>Current Handoff Note (v{String(detail.note.version)})</h4>
                  {!detail.noteAvailable && detail.noteError ? (
                    <div className="console-alert is-warn">
                      Note unavailable: {detail.noteError}
                    </div>
                  ) : detail.note.text !== null ? (
                    <>
                      <div className="muted mono">
                        Author: {detail.note.author ?? "unknown"} · Updated:{" "}
                        {detail.note.updatedAt ?? "—"}
                        {detail.note.textTruncated ? " (truncated)" : ""}
                      </div>
                      <pre className="console-pre">{detail.note.text}</pre>
                    </>
                  ) : (
                    <p className="muted">No handoff note set.</p>
                  )}
                </div>

                <div
                  className="sub-section"
                  data-testid="activity-note-history"
                >
                  <h4>Note History ({String(noteHistoryTotal)})</h4>
                  {noteHistory.length === 0 ? (
                    <p className="muted">No note revisions.</p>
                  ) : (
                    <>
                      <ul className="note-history-list">
                        {noteHistory.map((entry) => (
                          <li key={entry.version}>
                            <div className="muted mono">
                              v{String(entry.version)} · {entry.author} ·{" "}
                              {entry.createdAt}
                            </div>
                            <pre className="console-pre">
                              {entry.text ?? "(cleared)"}
                              {entry.textTruncated ? " [truncated]" : ""}
                            </pre>
                          </li>
                        ))}
                      </ul>
                      {noteHistoryHasMore && (
                        <button
                          type="button"
                          className="console-btn"
                          onClick={() => {
                            void loadMoreNoteHistory();
                          }}
                        >
                          Load More History
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div
                  className="sub-section"
                  data-testid="activity-logs-section"
                >
                  <div className="panel-header">
                    <h4>Activity Logs</h4>
                    {logsState?.hasMore && (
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
                  {logsState?.gapDetected && (
                    <div className="console-alert is-warn">
                      Log ring-buffer gap detected; jumped to {logsState.first}.
                    </div>
                  )}
                  <pre className="console-pre">
                    {logsBuffer.length > 0 ? logsBuffer : "(no log output)"}
                  </pre>
                </div>

                {(recentEvents.length > 0 || waitGapNotice) && (
                  <div
                    className="sub-section"
                    data-testid="activity-wait-events"
                  >
                    <h4>
                      Live Wait Events
                      {waitTerminated ? " (terminated)" : ""}
                    </h4>
                    {waitGapNotice && (
                      <div
                        className="console-alert is-warn"
                        role="status"
                        data-testid="activity-wait-gap-notice"
                      >
                        {waitGapNotice}
                      </div>
                    )}
                    {recentEvents.length > 0 && (
                      <ul className="probe-list">
                        {recentEvents.map((ev) => (
                          <li key={ev.seq} className="mono">
                            #{String(ev.seq)} {ev.kind} ({ev.at})
                            {ev.reason ? ` — ${ev.reason}` : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="muted">Select an activity to inspect.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export interface L1AppsBindingsPanelProps {
  readonly client: ConsoleClientPort;
  readonly refreshToken: number;
  readonly headCheckToken?: number;
  readonly fallbackPollingActive?: boolean;
}

export function L1AppsBindingsPanel({
  client,
  refreshToken,
  headCheckToken = 0,
  fallbackPollingActive = false,
}: L1AppsBindingsPanelProps): ReactNode {
  const [status, setStatus] = useState<ModuleStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<L1AppsBindingsResponse | null>(null);
  const [newerHeadCid, setNewerHeadCid] = useState<string | null>(null);
  const reqIdRef = useRef(0);
  const activeHeadCidRef = useRef<string | null>(null);
  const paginatedRef = useRef(false);
  const lastHeadCheckTokenRef = useRef(headCheckToken);

  const load = useCallback(
    async (
      appsOffset = 0,
      bindingsOffset = 0,
      appendApps = false,
      appendBindings = false,
    ) => {
      const reqId = ++reqIdRef.current;
      const isPagination = appendApps || appendBindings;
      if (!isPagination) {
        setStatus((prev) => (prev === "ready" ? "ready" : "loading"));
      }
      setError(null);
      try {
        // Fresh loads & Refresh renew the latest Content head (root: null).
        // Pagination pins to the active view's headCid so pages stay consistent.
        const res = await client.l1AppsBindings({
          root: isPagination ? activeHeadCidRef.current : null,
          appsOffset,
          bindingsOffset,
        });
        if (reqId !== reqIdRef.current) return;
        if (!isPagination) {
          activeHeadCidRef.current = res.headCid;
          paginatedRef.current = false;
          setNewerHeadCid(null);
        } else {
          paginatedRef.current = true;
        }
        setData((prev) => {
          if (!prev || !isPagination) return res;
          return {
            ...res,
            apps: appendApps ? [...prev.apps, ...res.apps] : prev.apps,
            appsOffset: appendApps ? res.appsOffset : prev.appsOffset,
            appsLimit: appendApps ? res.appsLimit : prev.appsLimit,
            appsHasMore: appendApps ? res.appsHasMore : prev.appsHasMore,
            bindings: appendBindings
              ? [...prev.bindings, ...res.bindings]
              : prev.bindings,
            bindingsOffset: appendBindings
              ? res.bindingsOffset
              : prev.bindingsOffset,
            bindingsLimit: appendBindings
              ? res.bindingsLimit
              : prev.bindingsLimit,
            bindingsHasMore: appendBindings
              ? res.bindingsHasMore
              : prev.bindingsHasMore,
          };
        });
        const isEmpty =
          res.totalApps === 0 &&
          res.totalBindings === 0 &&
          !res.fallback.present;
        setStatus(isEmpty ? "empty" : "ready");
      } catch (cause) {
        if (reqId !== reqIdRef.current) return;
        setStatus("unavailable");
        setError(errorMessage(cause));
      }
    },
    [client],
  );

  useEffect(() => {
    void load(0, 0, false, false);
  }, [load, refreshToken]);

  useEffect(() => {
    if (headCheckToken === lastHeadCheckTokenRef.current) return;
    lastHeadCheckTokenRef.current = headCheckToken;
    let cancelled = false;
    void client
      .kernelOverview()
      .then((overview) => {
        if (cancelled) return;
        const latestHead = overview.info.headCid;
        if (
          activeHeadCidRef.current !== null &&
          latestHead === activeHeadCidRef.current
        ) {
          return;
        }
        if (paginatedRef.current) {
          setNewerHeadCid(latestHead);
          return;
        }
        void load(0, 0, false, false);
      })
      .catch(() => {
        // Transient head check failure; next backoff tick will retry.
      });
    return () => {
      cancelled = true;
    };
  }, [client, headCheckToken, load]);

  return (
    <section
      className="console-panel"
      aria-label="Apps and Bindings"
      data-testid="l1-apps-bindings-panel"
    >
      <div className="panel-header">
        <div className="panel-title-row">
          <h2>Apps &amp; Bindings</h2>
          <span className="readonly-badge">Read-Only</span>
          <StatusPill status={status} />
          {fallbackPollingActive && (
            <span
              className="tag-pill"
              data-testid="l1-host-polling-indicator"
              data-poll-mode="sse-fallback"
              title="Kernel SSE is unavailable or stale; foreground backoff head checks watch for Content root changes."
            >
              Head Backoff Poll (5–60s)
            </span>
          )}
        </div>
        <div className="panel-actions">
          {data && (
            <span className="muted mono" data-testid="apps-bindings-head">
              Root {data.headCid}
            </span>
          )}
          <button
            type="button"
            className="console-btn"
            onClick={() => {
              void load(0, 0, false, false);
            }}
          >
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="console-alert is-error" role="alert">
          {error}
        </div>
      )}

      {newerHeadCid && (
        <div
          className="console-alert is-warn"
          role="status"
          data-testid="apps-bindings-newer-head-notice"
        >
          Newer Content root <span className="mono">{newerHeadCid}</span> is
          available while viewing pinned pages. Click Refresh to renew.
        </div>
      )}

      {data?.truncatedScan && (
        <div className="console-alert is-warn">
          Namespace scan reached entry cap; some entries may not be listed.
        </div>
      )}

      {status === "empty" && (
        <p className="muted" data-testid="apps-bindings-empty">
          No registered apps under /ipab/apps/* or bindings under /ipab/open/*.
        </p>
      )}

      {data && status !== "empty" && (
        <div className="split-grid">
          <div>
            <h3>Registered Apps ({String(data.totalApps)})</h3>
            <table
              className="console-table"
              data-testid="registered-apps-table"
            >
              <thead>
                <tr>
                  <th>Alias</th>
                  <th>Kind</th>
                  <th>Status</th>
                  <th>CID</th>
                </tr>
              </thead>
              <tbody>
                {data.apps.map((app) => (
                  <tr key={app.path}>
                    <td className="mono">{app.name}</td>
                    <td>{app.kind}</td>
                    <td>
                      <span className={`tag-pill is-${app.status}`}>
                        {app.status}
                      </span>
                    </td>
                    <td className="mono truncate">{app.cid}</td>
                  </tr>
                ))}
                {data.apps.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      No apps under /ipab/apps/*.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {data.appsHasMore && (
              <button
                type="button"
                className="console-btn"
                onClick={() => {
                  void load(data.apps.length, 0, true, false);
                }}
              >
                Load More Apps
              </button>
            )}
          </div>

          <div>
            <h3>Schema Bindings ({String(data.totalBindings)})</h3>
            <table
              className="console-table"
              data-testid="schema-bindings-table"
            >
              <thead>
                <tr>
                  <th>Schema</th>
                  <th>Status</th>
                  <th>Aliases</th>
                  <th>Target CID</th>
                </tr>
              </thead>
              <tbody>
                {data.bindings.map((binding) => (
                  <tr key={binding.path}>
                    <td className="mono">{binding.schema}</td>
                    <td>
                      <span className={`tag-pill is-${binding.status}`}>
                        {binding.status}
                      </span>
                    </td>
                    <td className="mono">
                      {binding.matchedAliases.length > 0
                        ? binding.matchedAliases.join(", ")
                        : "—"}
                    </td>
                    <td className="mono truncate">{binding.targetCid}</td>
                  </tr>
                ))}
                {data.bindings.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      No schema bindings under /ipab/open/*.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {data.bindingsHasMore && (
              <button
                type="button"
                className="console-btn"
                onClick={() => {
                  void load(0, data.bindings.length, false, true);
                }}
              >
                Load More Bindings
              </button>
            )}

            <div className="sub-section" data-testid="fallback-binding">
              <h4>Fallback Binding (/ipab/open/fallback)</h4>
              {data.fallback.present ? (
                <dl className="kv-grid">
                  <dt>Status</dt>
                  <dd>
                    <span className={`tag-pill is-${data.fallback.status}`}>
                      {data.fallback.status}
                    </span>
                  </dd>
                  <dt>Target CID</dt>
                  <dd className="mono">{data.fallback.targetCid}</dd>
                  <dt>Matched Aliases</dt>
                  <dd className="mono">
                    {data.fallback.matchedAliases.length > 0
                      ? data.fallback.matchedAliases.join(", ")
                      : "—"}
                  </dd>
                </dl>
              ) : (
                <p className="muted">Not configured.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export interface L1GatewayPanelProps {
  readonly client: ConsoleClientPort;
  readonly refreshToken: number;
  readonly l1Events: L1EventsState | null;
  readonly hostPollingActive?: boolean;
}

export function L1GatewayPanel({
  client,
  refreshToken,
  l1Events,
  hostPollingActive = false,
}: L1GatewayPanelProps): ReactNode {
  const [status, setStatus] = useState<ModuleStatus>("loading");
  const [hostStatus, setHostStatus] = useState<L1HostStatusResponseDto | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    setStatus((prev) => (prev === "ready" ? "ready" : "loading"));
    setError(null);
    try {
      const res = await client.l1HostStatus();
      if (reqId !== reqIdRef.current) return;
      setHostStatus(res);
      if (!res.available) {
        setStatus("unavailable");
      } else {
        setStatus(l1Events?.stale || res.events.stale ? "stale" : "ready");
      }
    } catch (cause) {
      if (reqId !== reqIdRef.current) return;
      setStatus("unavailable");
      setError(errorMessage(cause));
    }
  }, [client, l1Events?.stale]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const effectiveStatus: ModuleStatus =
    status === "ready" && l1Events?.stale ? "stale" : status;

  return (
    <section
      className="console-panel"
      aria-label="L1 Host and Gateway"
      data-testid="l1-gateway-panel"
    >
      <div className="panel-header">
        <div className="panel-title-row">
          <h2>Host &amp; Gateway</h2>
          <span className="readonly-badge">Read-Only</span>
          <StatusPill status={effectiveStatus} />
          <HostPollingIndicator
            l1Events={l1Events}
            hostPollingActive={hostPollingActive}
          />
        </div>
        <div className="panel-actions">
          {hostStatus && (
            <span className="muted mono">Checked {hostStatus.checkedAt}</span>
          )}
          <button
            type="button"
            className="console-btn"
            onClick={() => {
              void load();
            }}
          >
            Refresh Host Status
          </button>
        </div>
      </div>

      {effectiveStatus === "unavailable" && (
        <div
          className="console-alert is-warn"
          role="status"
          data-testid="gateway-unavailable"
        >
          <strong>L1 Host unavailable:</strong>{" "}
          {error ??
            (hostStatus && !hostStatus.available
              ? hostStatus.reason
              : "Could not reach local L1 Host.")}
          <button
            type="button"
            className="console-btn"
            onClick={() => {
              void load();
            }}
          >
            Retry
          </button>
        </div>
      )}

      {hostStatus?.available && (
        <div className="split-grid">
          <div className="detail-card" data-testid="gateway-status-card">
            <h3>Gateway / Remote</h3>
            <dl className="kv-grid">
              <dt>Enabled</dt>
              <dd>
                {hostStatus.gateway.enabled === null
                  ? "unknown"
                  : hostStatus.gateway.enabled
                    ? "yes"
                    : "no"}
              </dd>
              <dt>State</dt>
              <dd className="mono">{hostStatus.gateway.state}</dd>
              <dt>Listening</dt>
              <dd>{hostStatus.gateway.listening ? "yes" : "no"}</dd>
              <dt>Last Success</dt>
              <dd className="mono" data-testid="gateway-last-success">
                {hostStatus.gateway.lastSuccessAt ?? "never"}
              </dd>
              {hostStatus.gateway.endpoint && (
                <>
                  <dt>Endpoint</dt>
                  <dd className="mono">{hostStatus.gateway.endpoint}</dd>
                </>
              )}
              {hostStatus.gateway.reason && (
                <>
                  <dt>Reason</dt>
                  <dd className="mono">{hostStatus.gateway.reason}</dd>
                </>
              )}
            </dl>

            <div className="sub-section" data-testid="gateway-members-card">
              <h4>
                Remote Members (
                {hostStatus.gateway.membersAvailable
                  ? String(hostStatus.gateway.members.length)
                  : "unavailable"}
                )
              </h4>
              {!hostStatus.gateway.membersAvailable ? (
                <p className="muted">
                  Remote member status projection is unavailable on this Host
                  build.
                </p>
              ) : hostStatus.gateway.members.length === 0 ? (
                <p className="muted">No remote members configured.</p>
              ) : (
                <table
                  className="console-table"
                  data-testid="gateway-members-table"
                >
                  <thead>
                    <tr>
                      <th>Device ID</th>
                      <th>Auth</th>
                      <th>Connected</th>
                      <th>Conn / Streams</th>
                      <th>Last Success</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hostStatus.gateway.members.map((member) => (
                      <tr key={member.deviceId}>
                        <td className="mono">{member.deviceId}</td>
                        <td>{member.authorized ? "yes" : "no"}</td>
                        <td>
                          {member.connected ? "connected" : "disconnected"}
                        </td>
                        <td className="mono">
                          {String(member.activeConnections)} /{" "}
                          {String(member.activeStreams)}
                        </td>
                        <td className="mono">
                          {member.lastSuccessAt ?? "never"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          <div className="detail-card" data-testid="watchdog-status-card">
            <h3>L1 Watchdog &amp; Host Identity</h3>
            <dl className="kv-grid">
              <dt>Watchdog State</dt>
              <dd className="mono">{hostStatus.watchdog.state}</dd>
              <dt>Kernel PID</dt>
              <dd className="mono">
                {hostStatus.watchdog.pid !== null
                  ? String(hostStatus.watchdog.pid)
                  : "—"}
              </dd>
              <dt>Restart Count</dt>
              <dd className="mono">
                {String(hostStatus.watchdog.restartCount)}
              </dd>
              <dt>Shutdown Fence</dt>
              <dd>{hostStatus.shutdownFence ? "active" : "inactive"}</dd>
              <dt>Trust Unavailable</dt>
              <dd>{hostStatus.trustUnavailable ? "yes" : "no"}</dd>
              <dt>Device ID</dt>
              <dd className="mono">{hostStatus.deviceId}</dd>
              <dt>L1 Event Mode</dt>
              <dd className="mono">
                {hostStatus.events.mode}
                {hostStatus.events.connected ? " (connected)" : " (fallback)"}
              </dd>
            </dl>
          </div>
        </div>
      )}
    </section>
  );
}
