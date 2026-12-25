// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { ConsoleEventTracker } from "../src/server/host.js";
import { ConsoleApp } from "../src/shared/ConsoleApp.js";
import type { ConsoleClientPort } from "../src/shared/model.js";

type MockConsoleClient = {
  [K in keyof ConsoleClientPort]: Mock<ConsoleClientPort[K]>;
};

(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let activeRoot: Root | null = null;
let activeContainer: HTMLElement | null = null;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mountConsole(
  client: ConsoleClientPort,
  pollIntervalMs = 0,
  enableActivityWaitLoop = true,
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  activeRoot = root;
  activeContainer = container;
  act(() => {
    root.render(
      <ConsoleApp
        client={client}
        pollIntervalMs={pollIntervalMs}
        enableActivityWaitLoop={enableActivityWaitLoop}
      />,
    );
  });
  await flush();
  return container;
}

function findButtons(
  container: HTMLElement,
  text: string,
): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll("button")).filter(
    (btn) => btn.textContent.trim() === text,
  );
}

async function click(element: HTMLElement): Promise<void> {
  act(() => {
    element.click();
  });
  await flush();
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  act(() => {
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
}

function createMockClient(): MockConsoleClient {
  return {
    kernelOverview: vi
      .fn<ConsoleClientPort["kernelOverview"]>()
      .mockResolvedValue({
        reachable: true,
        info: {
          abiVersion: "1.0.0",
          implementation: { name: "ipab-kernel", version: "0.3.0" },
          deviceId: "dev-local",
          headCid: "bafyhead1",
          cursor: "cur-1",
        },
        appCid: "bafyapp1",
        events: {
          version: 1,
          connected: true,
          stale: false,
          contentVersion: 0,
          sessionsVersion: 0,
          trustVersion: 0,
          lastCursor: "cur-1",
          lastError: null,
        },
      }),
    events: vi.fn<ConsoleClientPort["events"]>().mockResolvedValue({
      version: 1,
      connected: true,
      stale: false,
      contentVersion: 0,
      sessionsVersion: 0,
      trustVersion: 0,
      lastCursor: "cur-1",
      lastError: null,
    }),
    contentBrowse: vi
      .fn<ConsoleClientPort["contentBrowse"]>()
      .mockImplementation((req) => {
        if (req.action === "list") {
          return Promise.resolve({
            action: "list",
            root: req.root ?? "bafyhead1",
            path: req.path ?? "/",
            cid: "bafydir1",
            entries: [
              { name: "docs", kind: "directory", cid: "bafydocs" },
              { name: "readme.txt", kind: "file", cid: "bafyreadme" },
            ],
            next: null,
          });
        }
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            root: req.root ?? "bafyhead1",
            path: req.path,
            cid: "bafyreadme",
            node: { kind: "file", size: "12" },
          });
        }
        if (req.action === "preview") {
          return Promise.resolve({
            action: "preview",
            root: req.root ?? "bafyhead1",
            path: req.path,
            nodeCid: "bafyreadme",
            preview: {
              kind: "text",
              text: "Hello Kernel",
              bytesRead: 12,
              totalSize: 12,
              truncated: false,
            },
          });
        }
        return Promise.resolve({
          action: "probe",
          items: req.cids.map((cid) => ({ cid, state: "complete" })),
          protectedUntil: "2026-01-01T00:00:00Z",
        });
      }),
    sessionQuery: vi
      .fn<ConsoleClientPort["sessionQuery"]>()
      .mockImplementation((req) => {
        if (req.action === "list") {
          return Promise.resolve({
            action: "list",
            processes: [
              {
                sessionId: "sess-run",
                appCid: "bafyapp1",
                argv: [],
                state: { kind: "running" },
                startedAt: "2026-01-01T00:00:00Z",
              },
              {
                sessionId: "sess-done",
                appCid: "bafyapp2",
                argv: [],
                state: {
                  kind: "exited",
                  endedAt: "2026-01-01T00:01:00Z",
                  exit: { kind: "code", code: 0 },
                },
                startedAt: "2026-01-01T00:00:00Z",
              },
            ],
            cursor: "cur-2",
          });
        }
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            process: {
              sessionId: req.sessionId,
              appCid: "bafyapp1",
              argv: [],
              state: { kind: "running" },
              startedAt: "2026-01-01T00:00:00Z",
            },
            cursor: "cur-2",
          });
        }
        return Promise.resolve({
          action: "read_logs",
          sessionId: req.sessionId,
          first: "10",
          next: "20",
          end: "30",
          cursor: "cur-2",
          text: "boot ok\n",
          byteLength: 8,
          gapDetected: true,
          hasMore: true,
        });
      }),
    sessionStop: vi.fn<ConsoleClientPort["sessionStop"]>().mockResolvedValue({
      action: "stop",
      snapshot: {
        process: {
          sessionId: "sess-run",
          appCid: "bafyapp1",
          argv: [],
          state: { kind: "stopping" },
          startedAt: "2026-01-01T00:00:00Z",
        },
        cursor: "cur-3",
      },
    }),
    sessionKill: vi.fn<ConsoleClientPort["sessionKill"]>().mockResolvedValue({
      action: "kill",
      snapshot: {
        process: {
          sessionId: "sess-run",
          appCid: "bafyapp1",
          argv: [],
          state: {
            kind: "exited",
            endedAt: "2026-01-01T00:01:00Z",
            exit: { kind: "killed" },
          },
          startedAt: "2026-01-01T00:00:00Z",
        },
        cursor: "cur-4",
      },
    }),
    trustOverview: vi
      .fn<ConsoleClientPort["trustOverview"]>()
      .mockImplementation((req) => {
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            localDeviceId: "dev-local",
            authority: {
              root: "root-key",
              generation: "1",
              epoch: "2",
              hasRoster: true,
            },
            roster: {
              status: "parsed",
              kid: "root-key",
              roster: {
                root: "root-key",
                generation: "1",
                epoch: "2",
                members: [],
              },
              members: [
                {
                  deviceId: "dev-local",
                  key: { kty: "OKP", crv: "Ed25519", x: "abc" },
                  isLocalDevice: true,
                },
              ],
            },
          });
        }
        if (req.action === "list_decisions") {
          return Promise.resolve({
            action: "list_decisions",
            appCid: req.appCid,
            deviceId: req.deviceId ?? null,
            epoch: "2",
            revision: "3",
            next: null,
            decisions: [
              {
                status: "parsed",
                kid: "root-key",
                decision: {
                  root: "root-key",
                  epoch: "2",
                  appCid: req.appCid,
                  deviceId: "dev-local",
                  action: "approve",
                  counter: "1",
                  barrier: "b1",
                },
              },
            ],
          });
        }
        return Promise.resolve({
          action: "evaluate",
          appCid: req.appCid,
          deviceId: req.deviceId,
          verdict: { trusted: true, epoch: "2", barrier: "b1" },
        });
      }),
    l1HostStatus: vi.fn<ConsoleClientPort["l1HostStatus"]>().mockResolvedValue({
      available: true,
      deviceId: "dev-local",
      workbenchRunId: "run-1",
      stateHash: "hash-1",
      trustUnavailable: false,
      shutdownFence: false,
      watchdog: {
        state: "running",
        pid: 4321,
        restartCount: 0,
        shutdownFence: false,
        kernelReachable: true,
        kernelVersion: "0.3.0",
        kernelBoot: "1.0.0",
      },
      gateway: {
        enabled: true,
        state: "running",
        listening: true,
        reason: null,
        endpoint: "http://127.0.0.1:8080",
        lastSuccessAt: "2026-01-01T00:00:00Z",
        members: [
          {
            deviceId: "peer-remote-1",
            authorized: true,
            connected: true,
            activeConnections: 1,
            activeStreams: 2,
            lastSuccessAt: "2026-01-01T00:00:00Z",
          },
        ],
        membersAvailable: true,
      },
      events: {
        available: true,
        mode: "sse",
        version: 1,
        connected: true,
        stale: false,
        servicesVersion: 1,
        activitiesVersion: 1,
        gatewayVersion: 1,
        lastCursor: "evt-1",
        lastEventAt: "2026-01-01T00:00:00Z",
        lastError: null,
      },
      checkedAt: "2026-01-01T00:00:00Z",
    }),
    l1Services: vi
      .fn<ConsoleClientPort["l1Services"]>()
      .mockImplementation((req) => {
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            available: true,
            service: {
              serviceId: req.serviceId,
              appCid: "bafysvc1",
              enabled: true,
              desired: "running",
              authorized: true,
              runtimeStatus: "running",
              consecutiveFailures: 0,
              totalRestarts: 2,
              nextRetryAt: null,
              lastError: "Bearer [REDACTED] timeout",
              lastErrorTruncated: false,
              activeRun: {
                runId: "run-svc-1",
                status: "running",
                sessionId: "sess-svc-1",
                exitKind: null,
                exitCode: null,
                exitSignal: null,
                startedAt: "2026-01-01T00:00:00Z",
                endedAt: null,
              },
              updatedAt: "2026-01-01T00:00:00Z",
              configRevision: 3,
              restartPolicy: "always",
              contractVersion: "1.0",
              argvTemplate: ["--port", "8080", "--token=[REDACTED]"],
              runGeneration: 2,
              failureWindowStartedAt: null,
              activeGrant: {
                grantId: "grant-1",
                active: true,
                approvedEpoch: "2",
                revokedReason: null,
                createdAt: "2026-01-01T00:00:00Z",
              },
            },
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        return Promise.resolve({
          action: "list",
          available: true,
          services: [
            {
              serviceId: "svc-gateway",
              appCid: "bafysvc1",
              enabled: true,
              desired: "running",
              authorized: true,
              runtimeStatus: "running",
              consecutiveFailures: 0,
              totalRestarts: 2,
              nextRetryAt: null,
              lastError: null,
              lastErrorTruncated: false,
              activeRun: {
                runId: "run-svc-1",
                status: "running",
                sessionId: "sess-svc-1",
                exitKind: null,
                exitCode: null,
                exitSignal: null,
                startedAt: "2026-01-01T00:00:00Z",
                endedAt: null,
              },
              updatedAt: "2026-01-01T00:00:00Z",
            },
          ],
          total: 1,
          offset: 0,
          limit: 50,
          hasMore: false,
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }),
    l1Activities: vi
      .fn<ConsoleClientPort["l1Activities"]>()
      .mockImplementation((req) => {
        if (req.action === "list") {
          return Promise.resolve({
            action: "list",
            available: true,
            activities: [
              {
                activityId: "act-1",
                appCid: "bafyact1",
                targetId: "/notes/doc1",
                lifecycle: "active",
                processState: "running",
                linkState: "detached",
                operationState: "idle",
                attachmentCount: 1,
                activeRunStatus: "running",
                sessionId: "sess-act-1",
                detachedSince: "2026-01-01T00:05:00Z",
                lastInteractionAt: "2026-01-01T00:05:00Z",
                updatedAt: "2026-01-01T00:05:00Z",
              },
            ],
            total: 1,
            offset: 0,
            limit: 50,
            hasMore: false,
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            available: true,
            activity: {
              activityId: req.activityId,
              appCid: "bafyact1",
              targetId: "/notes/doc1",
              lifecycle: "active",
              processState: "running",
              linkState: "detached",
              operationState: "idle",
              attachmentCount: 1,
              activeRunStatus: "running",
              sessionId: "sess-act-1",
              detachedSince: "2026-01-01T00:05:00Z",
              lastInteractionAt: "2026-01-01T00:05:00Z",
              updatedAt: "2026-01-01T00:05:00Z",
              createdAt: "2026-01-01T00:00:00Z",
              activeRun: {
                runId: "run-act-1",
                status: "running",
                sessionId: "sess-act-1",
                exitKind: null,
                exitCode: null,
                exitSignal: null,
                startedAt: "2026-01-01T00:00:00Z",
                endedAt: null,
              },
              attachments: [
                {
                  attachmentId: "att-1",
                  participantId: "agent-1",
                  expiresAt: "2026-01-01T00:10:00Z",
                  createdAt: "2026-01-01T00:00:00Z",
                  updatedAt: "2026-01-01T00:05:00Z",
                },
              ],
              note: {
                activityId: req.activityId,
                version: 2,
                text: "Reviewing draft",
                textTruncated: false,
                author: "agent-1",
                operationId: "op-2",
                updatedAt: "2026-01-01T00:06:00Z",
              },
              noteAvailable: true,
              noteError: null,
            },
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        if (req.action === "note_history") {
          return Promise.resolve({
            action: "note_history",
            available: true,
            activityId: req.activityId,
            entries: [
              {
                version: 2,
                text: "Reviewing draft",
                textTruncated: false,
                author: "agent-1",
                operationId: "op-2",
                createdAt: "2026-01-01T00:06:00Z",
              },
            ],
            total: 1,
            offset: 0,
            limit: 20,
            hasMore: false,
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        if (req.action === "read_logs") {
          return Promise.resolve({
            action: "read_logs",
            available: true,
            activityId: req.activityId,
            first: "0",
            next: "17",
            end: "17",
            text: "activity boot ok\n",
            byteLength: 17,
            gapDetected: false,
            hasMore: false,
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        const nextSeq = (req.afterSeq ?? 0) + 1;
        return Promise.resolve({
          action: "wait",
          available: true,
          activityId: req.activityId,
          events: [
            {
              seq: nextSeq,
              kind: "note_updated",
              at: "2026-01-01T00:06:00Z",
              reason: "updated",
              submissionId: null,
            },
          ],
          nextSeq,
          snapshotTail: nextSeq,
          hasMore: false,
          gapDetected: false,
          timedOut: false,
          terminated: true,
          reason: "activity stopped",
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }),
    l1AppsBindings: vi
      .fn<ConsoleClientPort["l1AppsBindings"]>()
      .mockResolvedValue({
        headCid: "bafyhead1",
        apps: [
          {
            name: "console",
            path: "/ipab/apps/console",
            cid: "bafyapp1",
            kind: "directory",
            status: "ok",
            issue: null,
          },
          {
            name: "broken-app",
            path: "/ipab/apps/broken-app",
            cid: "bafybroken",
            kind: "file",
            status: "mismatch",
            issue: "expected directory",
          },
        ],
        totalApps: 2,
        appsOffset: 0,
        appsLimit: 50,
        appsHasMore: false,
        bindings: [
          {
            schema: "bafyschema1",
            path: "/ipab/bindings/bafyschema1",
            targetCid: "bafyapp1",
            kind: "directory",
            matchedAliases: ["console"],
            status: "matched",
            issue: null,
          },
          {
            schema: "bafyschema2",
            path: "/ipab/bindings/bafyschema2",
            targetCid: "bafymissing",
            kind: "directory",
            matchedAliases: [],
            status: "unregistered",
            issue: null,
          },
        ],
        totalBindings: 2,
        bindingsOffset: 0,
        bindingsLimit: 50,
        bindingsHasMore: false,
        fallback: {
          present: false,
          path: "/ipab/bindings/default",
          targetCid: null,
          kind: null,
          matchedAliases: [],
          status: "unset",
          issue: null,
        },
        truncatedScan: false,
        checkedAt: "2026-01-01T00:00:00Z",
      }),
  };
}

afterEach(() => {
  if (activeRoot) {
    const root = activeRoot;
    activeRoot = null;
    act(() => {
      root.unmount();
    });
  }
  activeContainer?.remove();
  activeContainer = null;
});

describe("ConsoleApp UI", { tags: ["unit"] }, () => {
  it("renders kernel overview and handles unreachable retry", async () => {
    const client = createMockClient();
    client.kernelOverview.mockRejectedValueOnce(
      new Error("KERNEL_UNAVAILABLE: down"),
    );

    const container = await mountConsole(client);
    expect(container.textContent).toMatch(/Kernel unreachable:/i);

    await click(findButtons(container, "Retry")[0]!);
    expect(
      container.querySelector('[data-testid="kernel-info"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="abi-badge"]')?.textContent,
    ).toContain("1.0.0");
  });

  it("browses, inspects, previews, and probes content", async () => {
    const client = createMockClient();
    const container = await mountConsole(client);

    await click(findButtons(container, "Content")[0]!);
    expect(container.textContent).toContain("readme.txt");

    await click(findButtons(container, "Preview")[0]!);
    expect(
      container.querySelector('[data-testid="content-preview"]')?.textContent,
    ).toContain("Hello Kernel");

    const probeInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Probe CIDs"]',
    );
    expect(probeInput).not.toBeNull();
    await setInput(probeInput!, "bafyreadme");
    await click(findButtons(container, "Probe")[0]!);
    expect(
      container.querySelector('[data-testid="probe-results"]')?.textContent,
    ).toContain("complete");

    await click(findButtons(container, "Open")[0]!);
    expect(
      container.querySelector('[data-testid="content-path"]')?.textContent,
    ).toBe("/docs");
  });

  it("inspects sessions, reads logs, and requires explicit confirmation for Stop and Kill", async () => {
    const client = createMockClient();
    const container = await mountConsole(client);

    await click(findButtons(container, "Sessions")[0]!);
    expect(container.textContent).toContain("sess-run");

    await click(findButtons(container, "Inspect")[0]!);
    expect(
      container.querySelector('[data-testid="session-logs"]')?.textContent,
    ).toContain("boot ok");

    // Stop confirmation
    const stopButtons = findButtons(container, "Stop");
    expect(stopButtons[1]?.disabled).toBe(true);
    await click(stopButtons[0]!);
    expect(
      container.querySelector(
        '[role="dialog"][aria-label="Confirm Session Stop"]',
      ),
    ).not.toBeNull();
    await click(findButtons(container, "Confirm Stop")[0]!);
    expect(client.sessionStop).toHaveBeenCalledWith({
      sessionId: "sess-run",
      confirmSessionId: "sess-run",
    });

    // Kill confirmation requires checkbox
    const killButtons = findButtons(container, "Kill");
    await click(killButtons[0]!);
    expect(
      container.querySelector(
        '[role="dialog"][aria-label="Confirm Session Kill"]',
      ),
    ).not.toBeNull();
    const confirmKillBtn = findButtons(container, "Confirm Kill")[0]!;
    expect(confirmKillBtn.disabled).toBe(true);
    const checkbox = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    await click(checkbox);
    expect(confirmKillBtn.disabled).toBe(false);
    await click(confirmKillBtn);
    expect(client.sessionKill).toHaveBeenCalledWith({
      sessionId: "sess-run",
      confirmSessionId: "sess-run",
      confirmKill: true,
    });
  });

  it("displays trust authority, local device match, decisions, and evaluation", async () => {
    const client = createMockClient();
    const container = await mountConsole(client);

    await click(findButtons(container, "Trust")[0]!);
    expect(
      container.querySelector('[data-testid="trust-authority"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="roster-members"]')?.textContent,
    ).toContain("local device");

    await click(findButtons(container, "List Decisions")[0]!);
    expect(
      container.querySelector('[data-testid="trust-decisions"]')?.textContent,
    ).toContain("approve");

    await click(findButtons(container, "Evaluate")[0]!);
    expect(
      container.querySelector('[data-testid="trust-verdict"]')?.textContent,
    ).toContain("trusted");
  });

  it("handles content navigation, pagination, binary/empty previews, and errors", async () => {
    const client = createMockClient();
    client.contentBrowse.mockImplementation((req) => {
      if (req.action === "list") {
        if (req.after) {
          return Promise.resolve({
            action: "list",
            root: req.root ?? "bafyhead1",
            path: req.path ?? "/",
            cid: "bafydir1",
            entries: [{ name: "bin.dat", kind: "file", cid: "bafybin" }],
            next: null,
          });
        }
        return Promise.resolve({
          action: "list",
          root: req.root ?? "bafyhead1",
          path: req.path ?? "/",
          cid: "bafydir1",
          entries: [
            { name: "docs", kind: "directory", cid: "bafydocs" },
            { name: "bin.dat", kind: "file", cid: "bafybin" },
          ],
          next: "page-2",
        });
      }
      if (req.action === "inspect") {
        return Promise.resolve({
          action: "inspect",
          root: req.root ?? "bafyhead1",
          path: req.path,
          cid: "bafybin",
          node: { kind: "file", size: "128" },
        });
      }
      if (req.action === "preview") {
        return Promise.resolve({
          action: "preview",
          root: req.root ?? "bafyhead1",
          path: req.path,
          nodeCid: "bafybin",
          preview: {
            kind: "binary",
            hexPreview: "00 01",
            bytesRead: 64,
            totalSize: 128,
            truncated: true,
          },
        });
      }
      return Promise.reject(new Error("KERNEL_UNAVAILABLE: probe failed"));
    });

    const container = await mountConsole(client);
    await click(findButtons(container, "Content")[0]!);

    // Pin custom root CID and click Load Root
    const rootInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Pinned Root CID"]',
    )!;
    await setInput(rootInput, "bafycustomroot");
    await click(findButtons(container, "Switch Root")[0]!);

    // Load More pagination
    const loadMoreBtn = findButtons(container, "Load More")[0];
    if (loadMoreBtn) await click(loadMoreBtn);

    // Open directory then Up
    await click(findButtons(container, "Open")[0]!);
    const upBtn = findButtons(container, "Up")[0];
    if (upBtn) await click(upBtn);

    // Reset to Current HEAD
    const useHeadBtn = findButtons(container, "Use Current HEAD")[0];
    if (useHeadBtn) await click(useHeadBtn);

    // Inspect & binary preview
    const inspectBtns = findButtons(container, "Inspect");
    if (inspectBtns[0]) await click(inspectBtns[0]);
    const previewBtns = findButtons(container, "Preview");
    if (previewBtns[0]) await click(previewBtns[0]);
    expect(
      container.querySelector('[data-testid="content-preview"]')?.textContent,
    ).toMatch(/Binary/i);

    // Probe error
    const probeInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Probe CIDs"]',
    )!;
    await setInput(probeInput, "bafybin");
    await click(findButtons(container, "Probe")[0]!);
    expect(container.textContent).toContain("probe failed");
  });

  it("handles session log paging, exit kinds, cancel dialog, errors, and polling", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      client.events.mockResolvedValue({
        version: 2,
        connected: false,
        stale: true,
        contentVersion: 1,
        sessionsVersion: 1,
        trustVersion: 1,
        lastCursor: "cur-9",
        lastError: "stream dropped",
      });
      client.sessionQuery.mockImplementation((req) => {
        if (req.action === "list") {
          return Promise.resolve({
            action: "list",
            processes: [
              {
                sessionId: "sess-run",
                appCid: "bafyapp1",
                argv: [],
                state: { kind: "running" },
                startedAt: "2026-01-01T00:00:00Z",
              },
              {
                sessionId: "sess-sig",
                appCid: "bafyapp2",
                argv: [],
                state: {
                  kind: "exited",
                  endedAt: "2026-01-01T00:01:00Z",
                  exit: { kind: "signal", signal: 15 },
                },
                startedAt: "2026-01-01T00:00:00Z",
              },
              {
                sessionId: "sess-unk",
                appCid: "bafyapp3",
                argv: [],
                state: {
                  kind: "exited",
                  endedAt: "2026-01-01T00:01:00Z",
                  exit: { kind: "unknown" },
                },
                startedAt: "2026-01-01T00:00:00Z",
              },
              {
                sessionId: "sess-kill",
                appCid: "bafyapp4",
                argv: [],
                state: {
                  kind: "exited",
                  endedAt: "2026-01-01T00:01:00Z",
                  exit: { kind: "killed" },
                },
                startedAt: "2026-01-01T00:00:00Z",
              },
            ],
            cursor: "cur-2",
          });
        }
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            process: {
              sessionId: req.sessionId,
              appCid: "bafyapp1",
              argv: [],
              state: { kind: "running" },
              startedAt: "2026-01-01T00:00:00Z",
            },
            cursor: "cur-2",
          });
        }
        return Promise.resolve({
          action: "read_logs",
          sessionId: req.sessionId,
          first: "10",
          next: "20",
          end: "30",
          cursor: "cur-2",
          text: "line2\n",
          byteLength: 6,
          gapDetected: false,
          hasMore: true,
        });
      });

      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      activeRoot = root;
      activeContainer = container;
      act(() => {
        root.render(<ConsoleApp client={client} pollIntervalMs={50} />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60);
      });

      // Refresh button in header
      const refreshBtn = findButtons(container, "Refresh")[0];
      if (refreshBtn) await click(refreshBtn);

      await click(findButtons(container, "Sessions")[0]!);
      expect(container.textContent).toContain("signal 15");
      expect(container.textContent).toContain("killed");

      // Inspect and load more logs
      await click(findButtons(container, "Inspect")[0]!);
      const loadMoreLogs = findButtons(container, "Load More Logs")[0];
      if (loadMoreLogs) await click(loadMoreLogs);

      // Open Stop dialog and cancel it
      await click(findButtons(container, "Stop")[0]!);
      const cancelBtn = findButtons(container, "Cancel")[0];
      if (cancelBtn) await click(cancelBtn);

      // Trust tab with untrusted verdict, malformed roster/decisions, pagination, and custom inputs
      client.trustOverview.mockImplementation((req) => {
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            localDeviceId: "dev-local",
            authority: {
              root: "root-key",
              generation: "1",
              epoch: "2",
              hasRoster: true,
            },
            roster: {
              status: "parse_error",
              rawPayloadBytes: 10,
              error: "bad cbor",
              members: [],
            },
          });
        }
        if (req.action === "list_decisions") {
          return Promise.resolve({
            action: "list_decisions",
            appCid: req.appCid,
            deviceId: req.deviceId ?? null,
            epoch: "2",
            revision: "3",
            next: req.after ? null : "dec-2",
            decisions: [
              {
                status: "parse_error",
                rawPayloadBytes: 8,
                error: "bad decision",
              },
            ],
          });
        }
        return Promise.resolve({
          action: "evaluate",
          appCid: req.appCid,
          deviceId: req.deviceId,
          verdict: { trusted: false, epoch: "2", barrier: "b2" },
        });
      });

      await click(findButtons(container, "Trust")[0]!);
      const appCidInput = container.querySelector<HTMLInputElement>(
        'input[aria-label="Trust App CID"]',
      )!;
      const devIdInput = container.querySelector<HTMLInputElement>(
        'input[aria-label="Trust Device ID"]',
      )!;
      await setInput(appCidInput, "bafyother");
      await setInput(devIdInput, "dev-other");
      await click(findButtons(container, "Evaluate")[0]!);
      expect(
        container.querySelector('[data-testid="trust-verdict"]')?.textContent,
      ).toContain("untrusted");

      await click(findButtons(container, "List Decisions")[0]!);
      const moreDecisions = findButtons(container, "Load More Decisions")[0];
      if (moreDecisions) await click(moreDecisions);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders empty states and surfaces errors across Content, Sessions, and Trust tabs", async () => {
    const client = createMockClient();
    client.contentBrowse.mockRejectedValue(new Error("content fail"));
    client.sessionQuery.mockRejectedValue(new Error("session fail"));
    client.trustOverview.mockRejectedValue(new Error("trust fail"));

    const container = await mountConsole(client);

    await click(findButtons(container, "Content")[0]!);
    expect(container.textContent).toContain("content fail");

    await click(findButtons(container, "Sessions")[0]!);
    expect(container.textContent).toContain("session fail");

    await click(findButtons(container, "Trust")[0]!);
    expect(container.textContent).toContain("trust fail");
    await click(findButtons(container, "List Decisions")[0]!);
    await click(findButtons(container, "Evaluate")[0]!);
  });

  it("handles stop/kill action failures and empty lists gracefully", async () => {
    const client = createMockClient();
    client.contentBrowse.mockResolvedValue({
      action: "list",
      root: "bafyhead1",
      path: "/",
      cid: "bafyempty",
      entries: [],
      next: null,
    });
    client.sessionStop.mockRejectedValue(new Error("stop fail"));
    client.sessionKill.mockRejectedValue(new Error("kill fail"));

    const container = await mountConsole(client);
    await click(findButtons(container, "Content")[0]!);
    expect(container.textContent).toMatch(/empty|no entries/i);

    await click(findButtons(container, "Sessions")[0]!);
    await click(findButtons(container, "Stop")[0]!);
    await click(findButtons(container, "Confirm Stop")[0]!);
    expect(container.textContent).toContain("stop fail");

    await click(findButtons(container, "Kill")[0]!);
    const checkbox = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    await click(checkbox);
    await click(findButtons(container, "Confirm Kill")[0]!);
    expect(container.textContent).toContain("kill fail");
  });

  it("exercises Refresh button across tabs, connecting badge, and polling across sessions/trust/errors", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      let pollCount = 0;
      client.kernelOverview.mockResolvedValue({
        reachable: true,
        info: {
          abiVersion: "1.0.0",
          implementation: { name: "ipab-kernel", version: "0.3.0" },
          deviceId: "dev-1",
          headCid: "bafyhead1",
          cursor: "cur-1",
        },
        appCid: null,
        events: {
          version: 0,
          connected: false,
          stale: false,
          contentVersion: 0,
          sessionsVersion: 0,
          trustVersion: 0,
          lastCursor: null,
          lastError: null,
        },
      });
      client.events.mockImplementation(() => {
        pollCount += 1;
        if (pollCount === 1) {
          return Promise.reject(new Error("transient poll error"));
        }
        return Promise.resolve({
          version: pollCount,
          connected: true,
          stale: false,
          contentVersion: pollCount,
          sessionsVersion: pollCount,
          trustVersion: pollCount,
          lastCursor: `c-${pollCount}`,
          lastError: null,
        });
      });

      const container = await mountConsole(client, 200);
      expect(
        container.querySelector('[data-testid="event-stream-status"]')
          ?.textContent,
      ).toContain("connecting");

      // Refresh on Overview
      await click(findButtons(container, "Refresh")[0]!);

      // First poll throws (caught silently), second poll updates content
      await act(async () => {
        await vi.advanceTimersByTimeAsync(220);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(220);
      });

      // Content tab: Refresh + inspect/preview error paths + empty root submit
      await click(findButtons(container, "Content")[0]!);
      await click(findButtons(container, "Refresh")[0]!);
      const rootInput = container.querySelector<HTMLInputElement>(
        'input[aria-label="Pinned Root CID"]',
      )!;
      await setInput(rootInput, "   ");
      await click(findButtons(container, "Switch Root")[0]!);

      client.contentBrowse.mockRejectedValue(new Error("browse action fail"));
      const inspectBtn = findButtons(container, "Inspect")[0];
      if (inspectBtn) await click(inspectBtn);
      const previewBtn = findButtons(container, "Preview")[0];
      if (previewBtn) await click(previewBtn);

      // Sessions tab: Refresh + poll triggers sessions reload + inspect/loadMoreLogs error
      await click(findButtons(container, "Sessions")[0]!);
      await click(findButtons(container, "Refresh")[0]!);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(220);
      });

      // Trust tab: Refresh + poll triggers trust reload + empty appCid/deviceId guards
      await click(findButtons(container, "Trust")[0]!);
      await click(findButtons(container, "Refresh")[0]!);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(220);
      });
      const appCidInput = container.querySelector<HTMLInputElement>(
        'input[aria-label="Trust App CID"]',
      )!;
      await setInput(appCidInput, "   ");
      await click(findButtons(container, "List Decisions")[0]!);
      await click(findButtons(container, "Evaluate")[0]!);

      // Stale event stream badge + empty roster + empty decisions + empty probe
      client.kernelOverview.mockResolvedValue({
        reachable: true,
        info: {
          abiVersion: "1.0.0",
          implementation: { name: "ipab-kernel", version: "0.3.0" },
          deviceId: "dev-1",
          headCid: "bafyhead1",
          cursor: "cur-9",
        },
        appCid: "bafyapp1",
        events: {
          version: 9,
          connected: false,
          stale: true,
          contentVersion: 9,
          sessionsVersion: 9,
          trustVersion: 9,
          lastCursor: "c-9",
          lastError: "disconnected",
        },
      });
      client.trustOverview.mockImplementation((req) => {
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            localDeviceId: "dev-1",
            authority: {
              root: "r1",
              generation: "1",
              epoch: "1",
              hasRoster: false,
            },
            roster: { status: "not_installed", members: [] },
          });
        }
        return Promise.resolve({
          action: "list_decisions",
          appCid: req.appCid,
          deviceId: req.deviceId ?? null,
          epoch: "1",
          revision: "1",
          next: null,
          decisions: [],
        });
      });
      await click(findButtons(container, "Refresh")[0]!);
      expect(
        container.querySelector('[data-testid="event-stream-status"]')
          ?.textContent,
      ).toContain("stale");
      expect(container.textContent).toContain("No roster installed");

      await setInput(appCidInput, "bafyapp1");
      const devInput = container.querySelector<HTMLInputElement>(
        'input[aria-label="Trust Device ID"]',
      )!;
      await setInput(devInput, "");
      await click(findButtons(container, "List Decisions")[0]!);
      expect(container.textContent).toContain("No decision records found");

      // Empty probe guard
      await click(findButtons(container, "Content")[0]!);
      const probeInput = container.querySelector<HTMLInputElement>(
        'input[aria-label="Probe CIDs"]',
      )!;
      await setInput(probeInput, "   ");
      await click(findButtons(container, "Probe")[0]!);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders all 4 read-only L1 observability tabs with zero write controls", async () => {
    const client = createMockClient();
    const container = await mountConsole(client);

    // 1. Services tab
    await click(findButtons(container, "Services")[0]!);
    const servicesPanel = container.querySelector(
      '[data-testid="l1-services-panel"]',
    )!;
    expect(servicesPanel.textContent).toContain("Read-Only");
    expect(servicesPanel.textContent).toContain("svc-gateway");
    expect(servicesPanel.textContent).toContain("running");
    // Inspect service detail
    await click(findButtons(servicesPanel as HTMLElement, "Inspect")[0]!);
    const serviceDetail = container.querySelector(
      '[data-testid="service-detail"]',
    )!;
    expect(serviceDetail.textContent).toContain("svc-gateway");
    expect(serviceDetail.textContent).toContain("[REDACTED]");
    // No write controls in Services panel
    for (const label of [
      "Start",
      "Stop",
      "Restart",
      "Kill",
      "Delete",
      "Save",
      "Edit",
      "Add",
    ]) {
      expect(findButtons(servicesPanel as HTMLElement, label)).toHaveLength(0);
    }

    // 2. Activities & Notes tab
    await click(findButtons(container, "Activities")[0]!);
    const activitiesPanel = container.querySelector(
      '[data-testid="l1-activities-panel"]',
    )!;
    expect(activitiesPanel.textContent).toContain("Read-Only");
    expect(activitiesPanel.textContent).toContain("act-1");
    expect(activitiesPanel.textContent).toContain("detached");
    // Inspect activity -> loads inspect, note_history, read_logs
    await click(findButtons(activitiesPanel as HTMLElement, "Inspect")[0]!);
    const activityDetail = container.querySelector(
      '[data-testid="activity-detail"]',
    )!;
    expect(activityDetail.textContent).toContain("Reviewing draft");
    expect(activityDetail.textContent).toContain("activity boot ok");
    expect(activityDetail.textContent).toContain("v2");
    // No write controls in Activities panel
    for (const label of [
      "Close",
      "Kill",
      "Delete",
      "Save",
      "Edit",
      "Write Note",
      "Extend Lease",
    ]) {
      expect(findButtons(activitiesPanel as HTMLElement, label)).toHaveLength(
        0,
      );
    }

    // 3. Apps & Bindings tab
    await click(findButtons(container, "Apps & Bindings")[0]!);
    const appsPanel = container.querySelector(
      '[data-testid="l1-apps-bindings-panel"]',
    )!;
    expect(appsPanel.textContent).toContain("Read-Only");
    expect(appsPanel.textContent).toContain("console");
    expect(appsPanel.textContent).toContain("mismatch");
    expect(appsPanel.textContent).toContain("matched");
    expect(appsPanel.textContent).toContain("unregistered");
    for (const label of [
      "Register",
      "Bind",
      "Unbind",
      "Delete",
      "Remove",
      "Install",
    ]) {
      expect(findButtons(appsPanel as HTMLElement, label)).toHaveLength(0);
    }

    // 4. Gateway tab
    await click(findButtons(container, "Gateway")[0]!);
    const gatewayPanel = container.querySelector(
      '[data-testid="l1-gateway-panel"]',
    )!;
    expect(gatewayPanel.textContent).toContain("Read-Only");
    expect(gatewayPanel.textContent).toContain("127.0.0.1:8080");
    for (const label of ["Enable", "Disable", "Rotate", "Restart", "Save"]) {
      expect(findButtons(gatewayPanel as HTMLElement, label)).toHaveLength(0);
    }
  });

  it("handles L1 unavailable, empty, stale, and pagination states independently without breaking L0", async () => {
    const client = createMockClient();
    client.l1HostStatus.mockResolvedValue({
      available: false,
      reason: "L1 Host IPC offline",
      events: {
        available: false,
        mode: "unavailable",
        version: 0,
        connected: false,
        stale: false,
        servicesVersion: 0,
        activitiesVersion: 0,
        gatewayVersion: 0,
        lastCursor: null,
        lastEventAt: null,
        lastError: "L1 Host IPC offline",
      },
      checkedAt: "2026-01-01T00:00:00Z",
    });
    client.l1Services.mockResolvedValue({
      action: "list",
      available: true,
      services: [],
      total: 0,
      offset: 0,
      limit: 50,
      hasMore: false,
      checkedAt: "2026-01-01T00:00:00Z",
    });
    client.l1Activities.mockResolvedValue({
      action: "list",
      available: false,
      reason: "Activities IPC unreachable",
      checkedAt: "2026-01-01T00:00:00Z",
    });
    client.l1AppsBindings.mockResolvedValue({
      headCid: "bafyhead1",
      apps: [],
      totalApps: 0,
      appsOffset: 0,
      appsLimit: 50,
      appsHasMore: false,
      bindings: [],
      totalBindings: 0,
      bindingsOffset: 0,
      bindingsLimit: 50,
      bindingsHasMore: false,
      fallback: {
        present: false,
        path: "/ipab/bindings/default",
        targetCid: null,
        kind: null,
        matchedAliases: [],
        status: "unset",
        issue: null,
      },
      truncatedScan: false,
      checkedAt: "2026-01-01T00:00:00Z",
    });

    const container = await mountConsole(client);
    // L0 overview still renders normally
    expect(container.textContent).toContain("bafyhead1");

    await click(findButtons(container, "Services")[0]!);
    expect(
      container.querySelector('[data-testid="services-empty"]')?.textContent,
    ).toContain("No registered L1 services.");

    await click(findButtons(container, "Activities")[0]!);
    expect(
      container.querySelector('[data-testid="activities-unavailable"]')
        ?.textContent,
    ).toContain("Activities IPC unreachable");

    await click(findButtons(container, "Apps & Bindings")[0]!);
    expect(
      container.querySelector('[data-testid="apps-bindings-empty"]')
        ?.textContent,
    ).toContain("No registered apps");

    await click(findButtons(container, "Gateway")[0]!);
    expect(
      container.querySelector('[data-testid="gateway-unavailable"]')
        ?.textContent,
    ).toContain("L1 Host IPC offline");
  });

  it("uses L1 event invalidation and foreground backoff polling when L1 stream is stale", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      client.events.mockResolvedValue({
        version: 2,
        connected: true,
        stale: false,
        contentVersion: 0,
        sessionsVersion: 0,
        trustVersion: 0,
        lastCursor: "cur-2",
        lastError: null,
        l1: {
          available: true,
          mode: "polling",
          version: 2,
          connected: false,
          stale: true,
          servicesVersion: 2,
          activitiesVersion: 2,
          gatewayVersion: 2,
          lastCursor: "evt-2",
          lastEventAt: "2026-01-01T00:00:01Z",
          lastError: "SSE dropped",
        },
      });

      const container = await mountConsole(client, 200);
      await click(findButtons(container, "Services")[0]!);
      const beforeCalls = client.l1Services.mock.calls.length;

      // Advance poll to pick up L1 event stream stale + version bump
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(client.l1Services.mock.calls.length).toBeGreaterThan(beforeCalls);

      // Advance past initial 5s backoff (+/-20% jitter -> <= 6s)
      const afterEventCalls = client.l1Services.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6500);
      });
      expect(client.l1Services.mock.calls.length).toBeGreaterThan(
        afterEventCalls,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("exercises L1 pagination, refresh, retry, error alerts, and live activity wait loop", async () => {
    const client = createMockClient();

    // Services with pagination
    client.l1Services.mockImplementation((req) => {
      if (req.action === "list") {
        if ((req.offset ?? 0) === 0) {
          return Promise.resolve({
            action: "list",
            available: true,
            services: [
              {
                serviceId: "svc-a",
                appCid: "bafy1",
                enabled: true,
                authorized: true,
                desired: "running",
                runtimeStatus: "running",
                consecutiveFailures: 0,
                totalRestarts: 0,
                nextRetryAt: null,
                activeRun: null,
                lastError: null,
                lastErrorTruncated: false,
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            total: 2,
            offset: 0,
            limit: 1,
            hasMore: true,
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        return Promise.resolve({
          action: "list",
          available: true,
          services: [
            {
              serviceId: "svc-b",
              appCid: "bafy2",
              enabled: false,
              authorized: false,
              desired: "stopped",
              runtimeStatus: "stopped",
              consecutiveFailures: 1,
              totalRestarts: 1,
              nextRetryAt: "2026-01-01T00:01:00Z",
              activeRun: null,
              lastError: null,
              lastErrorTruncated: false,
              updatedAt: "2026-01-01T00:00:00Z",
            },
          ],
          total: 2,
          offset: 1,
          limit: 1,
          hasMore: false,
          checkedAt: "2026-01-01T00:00:01Z",
        });
      }
      return Promise.reject(new Error("inspect failed"));
    });

    // Activities with pagination + note history pagination + logs pagination + wait event
    client.l1Activities.mockImplementation((req) => {
      if (req.action === "list") {
        if ((req.offset ?? 0) === 0) {
          return Promise.resolve({
            action: "list",
            available: true,
            activities: [
              {
                activityId: "act-p1",
                appCid: "bafy1",
                targetId: "/notes/p1",
                lifecycle: "active",
                processState: "running",
                linkState: "attached",
                operationState: "idle",
                attachmentCount: 1,
                activeRunStatus: "running",
                sessionId: "sess-p1",
                detachedSince: null,
                lastInteractionAt: "2026-01-01T00:00:01Z",
                updatedAt: "2026-01-01T00:00:01Z",
              },
            ],
            total: 2,
            offset: 0,
            limit: 1,
            hasMore: true,
            checkedAt: "2026-01-01T00:00:01Z",
          });
        }
        return Promise.resolve({
          action: "list",
          available: true,
          activities: [
            {
              activityId: "act-p2",
              appCid: "bafy2",
              targetId: "/notes/p2",
              lifecycle: "closed",
              processState: "exited",
              linkState: "detached",
              operationState: "idle",
              attachmentCount: 0,
              activeRunStatus: null,
              sessionId: null,
              detachedSince: "2026-01-01T00:00:02Z",
              lastInteractionAt: "2026-01-01T00:00:02Z",
              updatedAt: "2026-01-01T00:00:02Z",
            },
          ],
          total: 2,
          offset: 1,
          limit: 1,
          hasMore: false,
          checkedAt: "2026-01-01T00:00:02Z",
        });
      }
      if (req.action === "inspect") {
        return Promise.resolve({
          action: "inspect",
          available: true,
          activity: {
            activityId: req.activityId,
            appCid: "bafy1",
            targetId: "/notes/p1",
            lifecycle: "active",
            processState: "running",
            linkState: "attached",
            operationState: "idle",
            attachmentCount: 1,
            activeRunStatus: "running",
            sessionId: "sess-p1",
            detachedSince: null,
            lastInteractionAt: "2026-01-01T00:00:01Z",
            updatedAt: "2026-01-01T00:00:01Z",
            targetRef: null,
            targetResolution: null,
            checkpointCid: null,
            savedCid: null,
            createdAt: "2026-01-01T00:00:00Z",
            activeRun: {
              runId: "r-p1",
              status: "running",
              sessionId: "sess-p1",
              exitKind: null,
              exitCode: null,
              exitSignal: null,
              startedAt: "2026-01-01T00:00:00Z",
              endedAt: null,
            },
            retention: null,
            attachments: [],
            noteAvailable: true,
            noteError: null,
            note: {
              activityId: req.activityId,
              version: 2,
              text: "Current note",
              textTruncated: false,
              updatedAt: "2026-01-01T00:00:01Z",
              author: "agent",
              operationId: "op-2",
            },
          },
          checkedAt: "2026-01-01T00:00:01Z",
        });
      }
      if (req.action === "note_history") {
        if ((req.offset ?? 0) === 0) {
          return Promise.resolve({
            action: "note_history",
            available: true,
            activityId: req.activityId,
            entries: [
              {
                version: 2,
                text: "v2",
                textTruncated: false,
                createdAt: "2026-01-01T00:00:01Z",
                author: "agent",
                operationId: "op-2",
              },
            ],
            total: 2,
            offset: 0,
            limit: 1,
            hasMore: true,
            checkedAt: "2026-01-01T00:00:01Z",
          });
        }
        return Promise.resolve({
          action: "note_history",
          available: true,
          activityId: req.activityId,
          entries: [
            {
              version: 1,
              text: null,
              textTruncated: false,
              createdAt: "2026-01-01T00:00:00Z",
              author: "user",
              operationId: "op-1",
            },
          ],
          total: 2,
          offset: 1,
          limit: 1,
          hasMore: false,
          checkedAt: "2026-01-01T00:00:01Z",
        });
      }
      if (req.action === "read_logs") {
        if (!req.offset) {
          return Promise.resolve({
            action: "read_logs",
            available: true,
            activityId: req.activityId,
            first: "0",
            next: "10",
            end: "20",
            text: "line-1\n",
            byteLength: 7,
            hasMore: true,
            gapDetected: false,
            checkedAt: "2026-01-01T00:00:01Z",
          });
        }
        return Promise.resolve({
          action: "read_logs",
          available: true,
          activityId: req.activityId,
          first: "10",
          next: "20",
          end: "20",
          text: "line-2\n",
          byteLength: 7,
          hasMore: false,
          gapDetected: true,
          checkedAt: "2026-01-01T00:00:02Z",
        });
      }
      return Promise.resolve({
        action: "wait",
        available: true,
        activityId: req.activityId,
        events: [
          {
            seq: 1,
            kind: "activity.completed",
            at: "2026-01-01T00:00:02Z",
            reason: "done",
            submissionId: null,
          },
        ],
        nextSeq: 1,
        snapshotTail: 1,
        hasMore: false,
        gapDetected: false,
        terminated: true,
        timedOut: false,
        reason: null,
        checkedAt: "2026-01-01T00:00:02Z",
      });
    });

    // Apps & Bindings with pagination
    client.l1AppsBindings.mockImplementation((req) =>
      Promise.resolve({
        headCid: "bafyhead99",
        apps: [
          {
            name: (req?.appsOffset ?? 0) === 0 ? "app1" : "app2",
            path: `/ipab/apps/${(req?.appsOffset ?? 0) === 0 ? "app1" : "app2"}`,
            cid: "bafyapp1",
            kind: "bundle",
            status: "ok",
            issue: null,
          },
        ],
        totalApps: 2,
        appsOffset: req?.appsOffset ?? 0,
        appsLimit: 1,
        appsHasMore: (req?.appsOffset ?? 0) === 0,
        bindings: [
          {
            schema: (req?.bindingsOffset ?? 0) === 0 ? "s1.v1" : "s2.v1",
            path: `/ipab/open/${(req?.bindingsOffset ?? 0) === 0 ? "s1.v1" : "s2.v1"}`,
            targetCid: "bafyapp1",
            kind: "bundle",
            status: "matched",
            matchedAliases: ["app1"],
            issue: null,
          },
        ],
        totalBindings: 2,
        bindingsOffset: req?.bindingsOffset ?? 0,
        bindingsLimit: 1,
        bindingsHasMore: (req?.bindingsOffset ?? 0) === 0,
        fallback: {
          present: false,
          path: "/ipab/open/fallback",
          targetCid: null,
          kind: null,
          status: "unset",
          matchedAliases: [],
          issue: null,
        },
        truncatedScan: true,
        checkedAt: "2026-01-01T00:00:00Z",
      }),
    );

    const container = await mountConsole(client, 60_000);

    // Services: refresh, load more, inspect error
    await click(findButtons(container, "Services")[0]!);
    await click(findButtons(container, "Refresh Services")[0]!);
    await click(findButtons(container, "Load More Services")[0]!);
    expect(container.textContent).toContain("svc-b");
    await click(findButtons(container, "Inspect")[0]!);
    expect(container.textContent).toContain("inspect failed");

    // Activities: refresh, load more, inspect + wait event + load more history + load more logs
    await click(findButtons(container, "Activities")[0]!);
    await click(findButtons(container, "Refresh Activities")[0]!);
    await click(findButtons(container, "Load More Activities")[0]!);
    expect(container.textContent).toContain("act-p2");
    await click(findButtons(container, "Inspect")[0]!);
    await click(findButtons(container, "Load More History")[0]!);
    await click(findButtons(container, "Load More Logs")[0]!);
    expect(container.textContent).toContain("(cleared)");
    expect(container.textContent).toContain("line-2");
    expect(container.textContent).toContain("activity.completed");

    // Apps & Bindings: refresh, load more apps, load more bindings
    await click(findButtons(container, "Apps & Bindings")[0]!);
    await click(findButtons(container, "Refresh")[0]!);
    await click(findButtons(container, "Load More Apps")[0]!);
    expect(container.textContent).toContain("app2");
    await click(findButtons(container, "Load More Bindings")[0]!);
    expect(container.textContent).toContain("s2.v1");

    // Gateway: refresh and error fallback
    await click(findButtons(container, "Gateway")[0]!);
    await click(findButtons(container, "Refresh Host Status")[0]!);
    client.l1HostStatus.mockRejectedValueOnce(new Error("gateway timeout"));
    await click(findButtons(container, "Refresh Host Status")[0]!);
    expect(container.textContent).toContain("gateway timeout");
    await click(findButtons(container, "Retry")[0]!);
  });

  it("renders L1 error, unavailable, empty, and mismatch states across all 4 panels", async () => {
    const client = createMockClient();
    client.l1Services.mockImplementation((req) => {
      if (req.action === "list") {
        return Promise.resolve({
          action: "list" as const,
          available: false as const,
          reason: "services IPC offline",
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      return Promise.resolve({
        action: "inspect" as const,
        available: false as const,
        serviceId: req.serviceId,
        reason: "service gone",
        checkedAt: "2026-01-01T00:00:00Z",
      });
    });
    client.l1Activities.mockImplementation((req) => {
      if (req.action === "list") {
        return Promise.resolve({
          action: "list" as const,
          available: false as const,
          reason: "activities IPC offline",
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      return Promise.resolve({
        action: req.action,
        available: false as const,
        activityId: req.activityId,
        reason: "activity offline",
        checkedAt: "2026-01-01T00:00:00Z",
      } as Awaited<ReturnType<ConsoleClientPort["l1Activities"]>>);
    });
    client.l1AppsBindings = vi
      .fn()
      .mockRejectedValueOnce(new Error("ns read failed"))
      .mockResolvedValue({
        headCid: "bafyhead0",
        apps: [
          {
            name: "badapp",
            path: "/ipab/apps/badapp",
            cid: "bafybad",
            kind: "file",
            status: "mismatch",
            issue: "expected bundle",
          },
        ],
        totalApps: 1,
        appsOffset: 0,
        appsLimit: 50,
        appsHasMore: false,
        bindings: [
          {
            schema: "broken.v1",
            path: "/ipab/open/by-schema/broken.v1",
            targetCid: "bafymissing",
            kind: "file",
            status: "unregistered",
            matchedAliases: [],
            issue: "target not registered",
          },
        ],
        totalBindings: 1,
        bindingsOffset: 0,
        bindingsLimit: 50,
        bindingsHasMore: false,
        fallback: {
          present: true,
          path: "/ipab/open/fallback",
          targetCid: "bafyfb",
          kind: "file",
          status: "mismatch",
          matchedAliases: [],
          issue: "fallback mismatch",
        },
        truncatedScan: false,
        checkedAt: "2026-01-01T00:00:00Z",
      });
    client.l1HostStatus = vi.fn().mockResolvedValue({
      available: false,
      reason: "host ipc unreachable",
      events: {
        available: false,
        mode: "unavailable",
        version: 0,
        connected: false,
        stale: true,
        servicesVersion: 0,
        activitiesVersion: 0,
        gatewayVersion: 0,
        lastCursor: null,
        lastEventAt: null,
        lastError: "host ipc unreachable",
      },
      checkedAt: "2026-01-01T00:00:00Z",
    });

    const container = await mountConsole(client, 60_000);

    // Services unavailable + Retry + throw
    await click(findButtons(container, "Services")[0]!);
    expect(container.textContent).toContain("services IPC offline");
    client.l1Services.mockRejectedValueOnce(new Error("services crashed"));
    await click(findButtons(container, "Retry")[0]!);
    expect(container.textContent).toContain("services crashed");

    // Activities unavailable + Retry + throw
    await click(findButtons(container, "Activities")[0]!);
    expect(container.textContent).toContain("activities IPC offline");
    client.l1Activities.mockRejectedValueOnce(new Error("activities crashed"));
    await click(findButtons(container, "Retry")[0]!);
    expect(container.textContent).toContain("activities crashed");

    // Apps & Bindings error -> Refresh -> mismatch/unregistered/fallback-mismatch
    await click(findButtons(container, "Apps & Bindings")[0]!);
    expect(container.textContent).toContain("ns read failed");
    await click(findButtons(container, "Refresh")[0]!);
    expect(container.textContent).toContain("badapp");
    expect(container.textContent).toContain("mismatch");
    expect(container.textContent).toContain("unregistered");
    expect(container.textContent).toContain("bafyfb");

    // Gateway unavailable
    await click(findButtons(container, "Gateway")[0]!);
    expect(container.textContent).toContain("host ipc unreachable");
  });

  it("exercises L1 fallback polling, visibilitychange, wait termination, and rich detail branches", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      client.events.mockResolvedValue({
        version: 1,
        connected: false,
        stale: true,
        contentVersion: 1,
        sessionsVersion: 1,
        trustVersion: 1,
        lastCursor: null,
        lastError: "disconnected",
        l1: {
          available: true,
          mode: "polling",
          version: 1,
          connected: false,
          stale: true,
          servicesVersion: 1,
          activitiesVersion: 1,
          gatewayVersion: 1,
          lastCursor: null,
          lastEventAt: null,
          lastError: "l1 sse dropped",
        },
      });

      client.l1Services.mockImplementation((req) => {
        if (req.action === "list") {
          return Promise.resolve({
            action: "list",
            available: true,
            services: [],
            total: 0,
            offset: 0,
            limit: 50,
            hasMore: false,
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        return Promise.resolve({
          action: "inspect",
          available: false,
          serviceId: req.serviceId,
          reason: "not found",
          checkedAt: "2026-01-01T00:00:00Z",
        });
      });

      let waitCalls = 0;
      client.l1Activities.mockImplementation((req) => {
        if (req.action === "list") {
          return Promise.resolve({
            action: "list",
            available: true,
            activities: [
              {
                activityId: "act-rich",
                appCid: "bafyrich",
                targetId: "/doc",
                lifecycle: "detached",
                processState: "running",
                linkState: "detached",
                operationState: "busy",
                attachmentCount: 2,
                activeRunStatus: "running",
                sessionId: "sess-rich",
                detachedSince: "2026-01-01T00:00:01Z",
                lastInteractionAt: "2026-01-01T00:00:02Z",
                updatedAt: "2026-01-01T00:00:03Z",
              },
            ],
            total: 1,
            offset: 0,
            limit: 50,
            hasMore: false,
            checkedAt: "2026-01-01T00:00:03Z",
          });
        }
        if (req.action === "inspect") {
          return Promise.resolve({
            action: "inspect",
            available: true,
            activity: {
              activityId: "act-rich",
              appCid: "bafyrich",
              targetId: "/doc",
              lifecycle: "detached",
              processState: "running",
              linkState: "detached",
              operationState: "busy",
              attachmentCount: 2,
              activeRunStatus: "running",
              sessionId: "sess-rich",
              activeRun: {
                runId: "run-9",
                sessionId: "sess-rich",
                status: "running",
                exitKind: null,
                exitCode: null,
                exitSignal: null,
                startedAt: "2026-01-01T00:00:00Z",
                endedAt: null,
              },
              recentRuns: [],
              createdAt: "2026-01-01T00:00:00Z",
              endedAt: null,
              detachedSince: "2026-01-01T00:00:01Z",
              lastInteractionAt: "2026-01-01T00:00:02Z",
              updatedAt: "2026-01-01T00:00:03Z",
              attachments: [
                {
                  attachmentId: "att-1",
                  participantId: "user-1",
                  expiresAt: "2026-01-02T00:00:00Z",
                  createdAt: "2026-01-01T00:00:00Z",
                  updatedAt: "2026-01-01T00:00:02Z",
                },
              ],
              note: {
                activityId: "act-rich",
                version: 0,
                text: null,
                textTruncated: false,
                author: null,
                operationId: null,
                updatedAt: null,
              },
              noteAvailable: false,
              noteError: "note store locked",
            },
            checkedAt: "2026-01-01T00:00:03Z",
          });
        }
        if (req.action === "note_history") {
          return Promise.resolve({
            action: "note_history",
            available: false,
            activityId: req.activityId,
            reason: "history unavailable",
            checkedAt: "2026-01-01T00:00:03Z",
          });
        }
        if (req.action === "read_logs") {
          return Promise.resolve({
            action: "read_logs",
            available: false,
            activityId: req.activityId,
            reason: "logs unavailable",
            checkedAt: "2026-01-01T00:00:03Z",
          });
        }
        waitCalls += 1;
        return Promise.resolve({
          action: "wait",
          available: true,
          activityId: req.activityId,
          events:
            waitCalls === 1
              ? [
                  {
                    seq: 10,
                    kind: "activity.stopped",
                    at: "2026-01-01T00:00:04Z",
                    reason: "done",
                    submissionId: null,
                  },
                ]
              : [],
          nextSeq: 10,
          snapshotTail: 10,
          hasMore: false,
          gapDetected: false,
          timedOut: false,
          terminated: true,
          reason: "activity stopped",
          checkedAt: "2026-01-01T00:00:04Z",
        });
      });

      client.l1HostStatus.mockResolvedValue({
        available: true,
        deviceId: "dev-deg",
        workbenchRunId: "wb-deg",
        stateHash: "hash-deg",
        trustUnavailable: true,
        shutdownFence: true,
        watchdog: {
          state: "degraded",
          pid: 5555,
          restartCount: 2,
          shutdownFence: true,
          kernelReachable: false,
          kernelVersion: "0.3.0-rc.0",
          kernelBoot: "boot-1",
        },
        gateway: {
          enabled: true,
          state: "reconnecting",
          listening: false,
          reason: "socket reset",
          endpoint: "wss://gw.example",
          lastSuccessAt: null,
          members: [],
          membersAvailable: true,
        },
        events: {
          available: true,
          mode: "polling",
          version: 1,
          connected: false,
          stale: true,
          servicesVersion: 1,
          activitiesVersion: 1,
          gatewayVersion: 1,
          lastCursor: null,
          lastEventAt: null,
          lastError: "l1 sse dropped",
        },
        checkedAt: "2026-01-01T00:00:04Z",
      });

      const container = await mountConsole(client, 5_000);

      // Services empty + fallback polling tick + visibilitychange
      await click(findButtons(container, "Services")[0]!);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });

      // Activities rich detail + wait terminated + noteError + logs/history unavailable
      await click(findButtons(container, "Activities")[0]!);
      await click(findButtons(container, "Inspect")[0]!);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      expect(container.textContent).toContain("note store locked");
      expect(container.textContent).toContain("user-1");
      expect(container.textContent).toContain("activity.stopped");
      expect(container.textContent).toContain("(no log output)");

      // Gateway degraded/reconnecting + fallback polling tick
      await click(findButtons(container, "Gateway")[0]!);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      expect(container.textContent).toContain("reconnecting");
      expect(container.textContent).toContain("socket reset");
    } finally {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      vi.useRealTimers();
    }
  });

  it("exercises L1 pagination, load more logs/history, gapDetected, and Gateway null/error branches", async () => {
    const client = createMockClient();

    client.l1Services.mockImplementation((req) => {
      if (req.action === "list") {
        const offset = req.offset ?? 0;
        return Promise.resolve({
          action: "list",
          available: true,
          services: [
            {
              serviceId: offset === 0 ? "svc-p1" : "svc-p2",
              appCid: "bafysvc",
              enabled: offset === 0,
              desired: offset === 0 ? "running" : "stopped",
              configRevision: 1,
              restartPolicy: "on-failure",
              runtimeStatus: offset === 0 ? "running" : "stopped",
              authorized: true,
              consecutiveFailures: 0,
              totalRestarts: 1,
              lastError: offset === 0 ? "transient hiccup" : null,
              lastErrorTruncated: false,
              nextRetryAt: null,
              activeRun: null,
              updatedAt: "2026-01-01T00:00:00Z",
            },
          ],
          total: 2,
          offset,
          limit: 1,
          hasMore: offset === 0,
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      return Promise.resolve({
        action: "inspect",
        available: true,
        service: {
          serviceId: req.serviceId,
          appCid: "bafysvc",
          enabled: false,
          desired: "stopped",
          configRevision: 1,
          restartPolicy: "never",
          contractVersion: "1.0",
          argvTemplate: ["--flag"],
          runtimeStatus: "stopped",
          authorized: true,
          activeGrant: null,
          runGeneration: 1,
          failureWindowStartedAt: null,
          consecutiveFailures: 0,
          totalRestarts: 3,
          lastError: "boom",
          lastErrorTruncated: false,
          nextRetryAt: null,
          activeRun: {
            runId: "run-1",
            sessionId: "sess-1",
            status: "exited",
            exitKind: "signal",
            exitCode: 137,
            exitSignal: 9,
            startedAt: "2026-01-01T00:00:00Z",
            endedAt: "2026-01-01T00:00:05Z",
          },
          updatedAt: "2026-01-01T00:00:00Z",
        },
        checkedAt: "2026-01-01T00:00:00Z",
      });
    });

    let logCalls = 0;
    client.l1Activities.mockImplementation((req) => {
      if (req.action === "list") {
        const offset = req.offset ?? 0;
        return Promise.resolve({
          action: "list",
          available: true,
          activities: [
            {
              activityId: offset === 0 ? "act-p1" : "act-p2",
              appCid: "bafyact",
              targetId: null,
              lifecycle: "active",
              processState: "running",
              linkState: "attached",
              operationState: "idle",
              attachmentCount: 0,
              activeRunStatus: "running",
              sessionId: "sess-a",
              detachedSince: null,
              lastInteractionAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
          ],
          total: 2,
          offset,
          limit: 1,
          hasMore: offset === 0,
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      if (req.action === "inspect") {
        return Promise.resolve({
          action: "inspect",
          available: true,
          activity: {
            activityId: req.activityId,
            appCid: "bafyact",
            targetId: null,
            lifecycle: "active",
            processState: "running",
            linkState: "attached",
            operationState: "idle",
            attachmentCount: 0,
            activeRunStatus: "running",
            sessionId: "sess-a",
            activeRun: {
              runId: "run-a",
              sessionId: "sess-a",
              status: "running",
              exitKind: null,
              exitCode: null,
              exitSignal: null,
              startedAt: "2026-01-01T00:00:00Z",
              endedAt: null,
            },
            recentRuns: [],
            createdAt: "2026-01-01T00:00:00Z",
            endedAt: null,
            detachedSince: null,
            lastInteractionAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
            attachments: [],
            note: {
              activityId: req.activityId,
              version: 2,
              text: "long note...",
              textTruncated: true,
              author: "dev",
              operationId: "op-2",
              updatedAt: "2026-01-01T00:00:01Z",
            },
            noteAvailable: true,
            noteError: null,
          },
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      if (req.action === "note_history") {
        const offset = req.offset ?? 0;
        return Promise.resolve({
          action: "note_history",
          available: true,
          activityId: req.activityId,
          entries: [
            {
              version: offset === 0 ? 2 : 1,
              text: offset === 0 ? "v2 text" : null,
              textTruncated: offset === 0,
              author: "dev",
              operationId: `op-${offset}`,
              createdAt: "2026-01-01T00:00:00Z",
            },
          ],
          total: 2,
          offset,
          limit: 1,
          hasMore: offset === 0,
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      if (req.action === "read_logs") {
        logCalls += 1;
        return Promise.resolve({
          action: "read_logs",
          available: true,
          activityId: req.activityId,
          first: "0",
          next: `cursor-${logCalls}`,
          end: "20",
          text: logCalls === 1 ? "line1\n" : "line2-after-gap\n",
          byteLength: 10,
          hasMore: logCalls < 2,
          gapDetected: logCalls === 2,
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      return Promise.reject(new Error("wait transient failure"));
    });

    client.l1AppsBindings.mockImplementation((req) =>
      Promise.resolve({
        headCid: "bafyroot",
        apps: [
          {
            name: (req?.appsOffset ?? 0) === 0 ? "app-1" : "app-2",
            path: "/ipab/apps/app-1",
            cid: "bafya1",
            kind: "bundle",
            status: "ok",
            issue: null,
          },
        ],
        totalApps: 2,
        appsOffset: req?.appsOffset ?? 0,
        appsLimit: 1,
        appsHasMore: (req?.appsOffset ?? 0) === 0,
        bindings: [
          {
            schema: (req?.bindingsOffset ?? 0) === 0 ? "sch-1" : "sch-2",
            path: "/ipab/open/sch-1",
            targetCid: "bafya1",
            kind: "bundle",
            matchedAliases: ["app-1"],
            status: "matched",
            issue: null,
          },
        ],
        totalBindings: 2,
        bindingsOffset: req?.bindingsOffset ?? 0,
        bindingsLimit: 1,
        bindingsHasMore: (req?.bindingsOffset ?? 0) === 0,
        fallback: {
          present: true,
          path: "/ipab/open/fallback",
          targetCid: "bafyfb",
          kind: "bundle",
          matchedAliases: [],
          status: "unregistered",
          issue: "Fallback CID is not registered",
        },
        truncatedScan: true,
        checkedAt: "2026-01-01T00:00:00Z",
      }),
    );

    let hostCalls = 0;
    client.l1HostStatus.mockImplementation(() => {
      hostCalls += 1;
      if (hostCalls === 1) {
        return Promise.resolve({
          available: true,
          deviceId: "dev-k",
          workbenchRunId: "wb-k",
          stateHash: "hash-k",
          trustUnavailable: false,
          shutdownFence: false,
          watchdog: {
            state: "running",
            pid: null,
            restartCount: 0,
            shutdownFence: false,
            kernelReachable: true,
            kernelVersion: "0.3.0-rc.0",
            kernelBoot: "1.0.0",
          },
          gateway: {
            enabled: null,
            state: "unknown",
            listening: false,
            reason: null,
            endpoint: null,
            lastSuccessAt: null,
            members: [],
            membersAvailable: false,
          },
          events: {
            available: true,
            mode: "sse",
            version: 1,
            connected: true,
            stale: false,
            servicesVersion: 1,
            activitiesVersion: 1,
            gatewayVersion: 1,
            lastCursor: "9",
            lastEventAt: "2026-01-01T00:00:00Z",
            lastError: null,
          },
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      return Promise.reject(new Error("host status network error"));
    });

    const container = await mountConsole(client);

    // Services pagination + inspect
    await click(findButtons(container, "Services")[0]!);
    const svcMore = findButtons(container, "Load More")[0];
    if (svcMore) await click(svcMore);
    await click(findButtons(container, "Inspect")[0]!);
    expect(container.textContent).toContain("run-1");

    // Activities pagination + inspect + load more history + load more logs
    await click(findButtons(container, "Activities")[0]!);
    const actMore = findButtons(container, "Load More")[0];
    if (actMore) await click(actMore);
    await click(findButtons(container, "Inspect")[0]!);
    expect(container.textContent).toContain("long note...");
    const histMore = findButtons(container, "Load More History")[0];
    if (histMore) await click(histMore);
    const logsMore = findButtons(container, "Load More Logs")[0];
    if (logsMore) await click(logsMore);
    expect(container.textContent).toContain("line2-after-gap");

    // Apps & Bindings pagination + fallback unregistered + truncated
    await click(findButtons(container, "Apps & Bindings")[0]!);
    const abMores = findButtons(container, "Load More");
    for (const btn of abMores) {
      await click(btn);
    }
    expect(container.textContent).toContain("unregistered");
    expect(container.textContent).toContain("bafyfb");

    // Gateway unknown/null fields, then Refresh throws error
    await click(findButtons(container, "Gateway")[0]!);
    expect(container.textContent).toContain("unknown");
    await click(findButtons(container, "Refresh Host Status")[0]!);
    expect(container.textContent).toContain("host status network error");
  });

  it("exercises Activities wait loop, unavailable detail facets, and Services error/unavailable states", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      let svcMode: "unavailable" | "error" | "ok" = "unavailable";
      client.l1Services.mockImplementation(() => {
        if (svcMode === "unavailable") {
          return Promise.resolve({
            action: "list" as const,
            available: false as const,
            reason: "l1 offline",
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        if (svcMode === "error") {
          return Promise.reject(new Error("svc boom"));
        }
        return Promise.resolve({
          action: "list" as const,
          available: true as const,
          services: [],
          total: 0,
          offset: 0,
          limit: 50,
          hasMore: false,
          checkedAt: "2026-01-01T00:00:00Z",
        });
      });

      let waitCalls = 0;
      let inspectUnavailable = false;
      client.l1Activities.mockImplementation((input) => {
        if (input.action === "list") {
          return Promise.resolve({
            action: "list" as const,
            available: true as const,
            activities: [
              {
                activityId: "act-wait",
                appCid: "bafya",
                targetId: null,
                lifecycle: "running",
                processState: "running",
                linkState: "attached",
                operationState: "idle",
                attachmentCount: 0,
                activeRunStatus: "running",
                sessionId: "sess-w",
                detachedSince: null,
                lastInteractionAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            total: 1,
            offset: 0,
            limit: 50,
            hasMore: false,
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        if (input.action === "inspect") {
          if (inspectUnavailable) {
            return Promise.resolve({
              action: "inspect" as const,
              available: false as const,
              activityId: input.activityId,
              reason: "activity vanished",
              checkedAt: "2026-01-01T00:00:00Z",
            });
          }
          return Promise.resolve({
            action: "inspect" as const,
            available: true as const,
            activity: {
              activityId: "act-wait",
              appCid: "bafya",
              targetId: null,
              lifecycle: "running",
              processState: "running",
              linkState: "attached",
              operationState: "idle",
              attachmentCount: 0,
              activeRunStatus: "running",
              sessionId: "sess-w",
              detachedSince: null,
              lastInteractionAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
              activeRun: null,
              recentRuns: [],
              attachments: [],
              note: {
                activityId: "act-wait",
                version: 0,
                text: null,
                textTruncated: false,
                author: null,
                operationId: null,
                updatedAt: null,
              },
              noteAvailable: false,
              noteError: "no note",
              createdAt: "2026-01-01T00:00:00Z",
              endedAt: null,
            },
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        if (input.action === "note_history") {
          return Promise.resolve({
            action: "note_history" as const,
            available: false as const,
            activityId: input.activityId,
            reason: "history unavailable",
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        if (input.action === "read_logs") {
          return Promise.resolve({
            action: "read_logs" as const,
            available: false as const,
            activityId: input.activityId,
            reason: "logs unavailable",
            checkedAt: "2026-01-01T00:00:00Z",
          });
        }
        waitCalls += 1;
        if (waitCalls === 1) {
          return Promise.resolve({
            action: "wait" as const,
            available: true as const,
            activityId: "act-wait",
            events: [
              {
                seq: 5,
                kind: "note.updated",
                at: "2026-01-01T00:00:01Z",
                reason: null,
                submissionId: null,
              },
            ],
            nextSeq: 5,
            terminated: false,
            snapshotTail: 5,
            timedOut: false,
            hasMore: false,
            gapDetected: false,
            reason: null,
            checkedAt: "2026-01-01T00:00:01Z",
          });
        }
        inspectUnavailable = true;
        return Promise.resolve({
          action: "wait" as const,
          available: true as const,
          activityId: "act-wait",
          events: [
            {
              seq: 6,
              kind: "activity.ended",
              at: "2026-01-01T00:00:02Z",
              reason: "done",
              submissionId: null,
            },
          ],
          nextSeq: 6,
          terminated: true,
          snapshotTail: 6,
          timedOut: false,
          hasMore: false,
          gapDetected: false,
          reason: null,
          checkedAt: "2026-01-01T00:00:02Z",
        });
      });

      const container = await mountConsole(client, 0, true);

      // Services unavailable -> error -> empty ready
      await click(findButtons(container, "Services")[0]!);
      expect(container.textContent).toContain("l1 offline");
      svcMode = "error";
      await click(findButtons(container, "Refresh Services")[0]!);
      expect(container.textContent).toContain("svc boom");
      svcMode = "ok";
      await click(findButtons(container, "Refresh Services")[0]!);
      expect(container.textContent).toContain("No registered L1 services.");

      // Activities with wait loop enabled
      await click(findButtons(container, "Activities")[0]!);
      await click(findButtons(container, "Inspect")[0]!);
      expect(waitCalls).toBeGreaterThanOrEqual(1);
      expect(container.textContent).toContain("note.updated");

      // Fire visibilitychange while hidden (no-op), then visible + advance timer to trigger 2nd wait (terminated: true)
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      await flush();
      expect(waitCalls).toBeGreaterThanOrEqual(2);
      expect(container.textContent).toContain("activity vanished");
    } finally {
      vi.useRealTimers();
    }
  });

  it("covers Apps & Bindings empty/error, Gateway unavailable/retry/stale, header Refresh, and L1 fallback polling", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      let appsMode: "empty" | "error" | "ok" = "empty";
      let gwMode: "unavailable" | "error" | "ok" = "unavailable";

      client.events.mockImplementation(() =>
        Promise.resolve({
          version: 1,
          connected: false,
          stale: false,
          contentVersion: 0,
          sessionsVersion: 0,
          trustVersion: 0,
          lastCursor: null,
          lastError: null,
          l1: {
            available: true,
            mode: "polling" as const,
            version: 1,
            connected: false,
            stale: true,
            servicesVersion: 1,
            activitiesVersion: 1,
            gatewayVersion: 1,
            lastCursor: null,
            lastEventAt: null,
            lastError: "reconnecting",
          },
        }),
      );

      client.l1AppsBindings.mockImplementation(() => {
        if (appsMode === "error")
          return Promise.reject(new Error("apps failed"));
        if (appsMode === "empty") {
          return Promise.resolve({
            headCid: "bafyhead1",
            apps: [],
            totalApps: 0,
            appsOffset: 0,
            appsLimit: 25,
            appsHasMore: false,
            bindings: [],
            totalBindings: 0,
            bindingsOffset: 0,
            bindingsLimit: 25,
            bindingsHasMore: false,
            fallback: {
              present: false,
              path: "/ipab/open/fallback",
              targetCid: null,
              kind: null,
              status: "unset" as const,
              matchedAliases: [],
              issue: null,
            },
            truncatedScan: false,
            checkedAt: "2026-04-20T00:00:00.000Z",
          });
        }
        return Promise.resolve({
          headCid: "bafyhead1",
          apps: [
            {
              name: "alpha",
              path: "/ipab/apps/alpha",
              cid: "bafyalpha",
              kind: "file" as const,
              status: "ok" as const,
              issue: null,
            },
          ],
          totalApps: 1,
          appsOffset: 0,
          appsLimit: 25,
          appsHasMore: false,
          bindings: [],
          totalBindings: 0,
          bindingsOffset: 0,
          bindingsLimit: 25,
          bindingsHasMore: false,
          fallback: {
            present: false,
            path: "/ipab/open/fallback",
            targetCid: null,
            kind: null,
            status: "unset" as const,
            matchedAliases: [],
            issue: null,
          },
          truncatedScan: false,
          checkedAt: "2026-04-20T00:00:00.000Z",
        });
      });

      const staleEvents = {
        available: true,
        mode: "polling" as const,
        version: 1,
        connected: false,
        stale: true,
        servicesVersion: 1,
        activitiesVersion: 1,
        gatewayVersion: 1,
        lastCursor: null,
        lastEventAt: null,
        lastError: "stale",
      };

      client.l1HostStatus.mockImplementation(() => {
        if (gwMode === "error") return Promise.reject(new Error("gw boom"));
        if (gwMode === "unavailable") {
          return Promise.resolve({
            available: false as const,
            reason: "host down",
            events: staleEvents,
            checkedAt: "2026-04-20T00:00:00.000Z",
          });
        }
        return Promise.resolve({
          available: true as const,
          deviceId: "dev-k",
          workbenchRunId: "wb-1",
          stateHash: "hash-k",
          trustUnavailable: false,
          shutdownFence: false,
          watchdog: {
            state: "running",
            pid: null,
            restartCount: 0,
            shutdownFence: false,
            kernelReachable: true,
            kernelVersion: "0.3.0-rc.0",
            kernelBoot: "1.0.0",
          },
          gateway: {
            enabled: null,
            state: "unknown",
            listening: false,
            reason: null,
            endpoint: null,
            lastSuccessAt: null,
            members: [],
            membersAvailable: false,
          },
          events: staleEvents,
          checkedAt: "2026-04-20T00:00:00.000Z",
        });
      });

      const container = await mountConsole(client, 100, false);

      // Apps & Bindings: empty -> error -> ok (fallback unset)
      await click(findButtons(container, "Apps & Bindings")[0]!);
      expect(container.textContent).toContain("No registered apps under");
      appsMode = "error";
      await click(findButtons(container, "Refresh")[0]!);
      expect(container.textContent).toContain("apps failed");
      appsMode = "ok";
      await click(findButtons(container, "Refresh")[0]!);
      expect(container.textContent).toContain("alpha");
      expect(container.textContent).toContain("Not configured.");

      // Gateway: unavailable -> error + Retry -> ok (enabled: null, stale)
      await click(findButtons(container, "Gateway")[0]!);
      expect(container.textContent).toContain("host down");
      gwMode = "error";
      await click(findButtons(container, "Retry")[0]!);
      expect(container.textContent).toContain("gw boom");
      gwMode = "ok";
      await click(findButtons(container, "Refresh")[0]!);
      expect(container.textContent).toContain("unknown");

      // Advance timers so L1 fallback backoff polling fires on Gateway, Services, Activities
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      await flush();

      await click(findButtons(container, "Services")[0]!);
      await click(findButtons(container, "Refresh")[0]!);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      await flush();

      await click(findButtons(container, "Activities")[0]!);
      await click(findButtons(container, "Refresh")[0]!);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      await flush();

      // Also exercise visibilitychange hidden -> visible on fallback poll
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }
  });

  it("covers service detail rich/error branches and activity history/log/wait error branches", async () => {
    const client = createMockClient();
    let svcInspectMode: "rich" | "unavail" | "error" = "rich";
    client.l1Services.mockImplementation((req) => {
      if (req.action === "list") {
        return Promise.resolve({
          action: "list",
          available: true,
          services: [
            {
              serviceId: "svc-edge",
              appCid: "bafyedge",
              enabled: false,
              desired: "stopped",
              configRevision: 3,
              restartPolicy: "on-failure",
              runtimeStatus: "backoff",
              authorized: false,
              consecutiveFailures: 2,
              totalRestarts: 4,
              lastError: "boom",
              lastErrorTruncated: false,
              nextRetryAt: "2026-04-20T00:05:00.000Z",
              activeRun: null,
              updatedAt: "2026-04-20T00:00:00.000Z",
            },
          ],
          total: 1,
          offset: 0,
          limit: 50,
          hasMore: false,
          checkedAt: "2026-04-20T00:00:00.000Z",
        });
      }
      if (svcInspectMode === "unavail") {
        return Promise.resolve({
          action: "inspect",
          available: false,
          serviceId: req.serviceId,
          reason: "svc vanished",
          checkedAt: "2026-04-20T00:00:00.000Z",
        });
      }
      if (svcInspectMode === "error") {
        return Promise.reject(new Error("svc inspect failed"));
      }
      return Promise.resolve({
        action: "inspect",
        available: true,
        service: {
          serviceId: "svc-edge",
          appCid: "bafyedge",
          enabled: false,
          desired: "stopped",
          configRevision: 3,
          restartPolicy: "on-failure",
          contractVersion: "1.0",
          argvTemplate: ["--flag"],
          runtimeStatus: "backoff",
          authorized: false,
          activeGrant: {
            grantId: "g-1",
            active: false,
            approvedEpoch: "1",
            revokedReason: "expired",
            createdAt: "2026-04-20T00:00:00.000Z",
          },
          runGeneration: 1,
          failureWindowStartedAt: null,
          consecutiveFailures: 2,
          totalRestarts: 4,
          lastError: "boom",
          lastErrorTruncated: true,
          nextRetryAt: "2026-04-20T00:05:00.000Z",
          activeRun: {
            runId: "run-nosess",
            status: "running",
            sessionId: null,
            exitKind: null,
            exitCode: null,
            exitSignal: null,
            startedAt: "2026-04-20T00:00:00.000Z",
            endedAt: null,
          },
          updatedAt: "2026-04-20T00:00:00.000Z",
        },
        checkedAt: "2026-04-20T00:00:00.000Z",
      });
    });

    let actInspectThrow = false;
    let actWaitCalls = 0;
    client.l1Activities.mockImplementation((req) => {
      if (req.action === "list") {
        return Promise.resolve({
          action: "list",
          available: true,
          activities: [
            {
              activityId: "act-err",
              appCid: "bafyact",
              targetId: null,
              lifecycle: "active",
              processState: "running",
              linkState: "attached",
              operationState: "idle",
              attachmentCount: 0,
              activeRunStatus: "running",
              sessionId: "sess-1",
              detachedSince: null,
              lastInteractionAt: "2026-04-20T00:00:00.000Z",
              updatedAt: "2026-04-20T00:00:00.000Z",
            },
          ],
          total: 1,
          offset: 0,
          limit: 50,
          hasMore: false,
          checkedAt: "2026-04-20T00:00:00.000Z",
        });
      }
      if (req.action === "inspect") {
        if (actInspectThrow)
          return Promise.reject(new Error("act inspect failed"));
        return Promise.resolve({
          action: "inspect",
          available: true,
          activity: {
            activityId: "act-err",
            appCid: "bafyact",
            targetId: null,
            lifecycle: "active",
            processState: "running",
            linkState: "attached",
            operationState: "idle",
            attachmentCount: 0,
            activeRunStatus: "running",
            sessionId: "sess-1",
            detachedSince: null,
            lastInteractionAt: "2026-04-20T00:00:00.000Z",
            updatedAt: "2026-04-20T00:00:00.000Z",
            activeRun: null,
            recentRuns: [],
            attachments: [],
            note: {
              activityId: "act-err",
              version: 1,
              text: "note1",
              textTruncated: true,
              author: null,
              operationId: "op-1",
              updatedAt: null,
            },
            noteAvailable: true,
            noteError: null,
            createdAt: "2026-04-20T00:00:00.000Z",
            endedAt: null,
          },
          checkedAt: "2026-04-20T00:00:00.000Z",
        });
      }
      if (req.action === "note_history") {
        if (req.offset && req.offset > 0) {
          return Promise.reject(new Error("history load more failed"));
        }
        return Promise.resolve({
          action: "note_history",
          available: true,
          activityId: req.activityId,
          entries: [
            {
              version: 1,
              text: "note1",
              textTruncated: false,
              author: "dev",
              operationId: "op-1",
              createdAt: "2026-04-20T00:00:00.000Z",
            },
          ],
          total: 2,
          offset: 0,
          limit: 1,
          hasMore: true,
          checkedAt: "2026-04-20T00:00:00.000Z",
        });
      }
      if (req.action === "read_logs") {
        if (req.offset !== null && req.offset !== undefined) {
          return Promise.reject(new Error("logs load more failed"));
        }
        return Promise.resolve({
          action: "read_logs",
          available: true,
          activityId: req.activityId,
          first: "0",
          next: "5",
          end: "10",
          text: "hello",
          byteLength: 5,
          gapDetected: false,
          hasMore: true,
          checkedAt: "2026-04-20T00:00:00.000Z",
        });
      }
      actWaitCalls += 1;
      if (actWaitCalls === 1) {
        return Promise.reject(new Error("wait failed"));
      }
      return Promise.resolve({
        action: "wait",
        available: false,
        activityId: req.activityId,
        reason: "wait disabled",
        checkedAt: "2026-04-20T00:00:00.000Z",
      });
    });

    const container = await mountConsole(client, 0, true);

    // Services: rich detail -> unavailable -> error
    await click(findButtons(container, "Services")[0]!);
    await click(findButtons(container, "Inspect")[0]!);
    expect(container.textContent).toContain("disabled");
    expect(container.textContent).toContain("revoked");
    expect(container.textContent).toContain("(truncated)");
    expect(container.textContent).toContain("run-nosess");

    svcInspectMode = "unavail";
    await click(findButtons(container, "Inspect")[0]!);
    expect(container.textContent).toContain("svc vanished");

    svcInspectMode = "error";
    await click(findButtons(container, "Inspect")[0]!);
    expect(container.textContent).toContain("svc inspect failed");

    // Activities: inspect -> wait error + wait unavailable + load more history error + load more logs error + inspect error
    await click(findButtons(container, "Activities")[0]!);
    await click(findButtons(container, "Inspect")[0]!);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flush();
    const moreHist = findButtons(container, "Load More History")[0];
    expect(moreHist).toBeDefined();
    await click(moreHist!);
    expect(container.textContent).toContain("history load more failed");
    const moreLogs = findButtons(container, "Load More Logs")[0];
    expect(moreLogs).toBeDefined();
    await click(moreLogs!);
    expect(container.textContent).toContain("logs load more failed");
    actInspectThrow = true;
    await click(findButtons(container, "Inspect")[0]!);
    expect(container.textContent).toContain("act inspect failed");
  });

  it("covers Apps & Bindings pagination/truncation/error and Gateway edge/error branches", async () => {
    const client = createMockClient();
    let appsThrow = false;
    client.l1AppsBindings.mockImplementation((req) => {
      if (appsThrow) return Promise.reject(new Error("apps scan failed"));
      const appsOffset = req?.appsOffset ?? 0;
      const bindingsOffset = req?.bindingsOffset ?? 0;
      return Promise.resolve({
        headCid: "bafyhead99",
        apps:
          appsOffset === 0
            ? [
                {
                  name: "alpha",
                  path: "/ipab/apps/alpha",
                  cid: "bafyalpha",
                  kind: "bundle",
                  status: "ok",
                  issue: null,
                },
              ]
            : [
                {
                  name: "beta",
                  path: "/ipab/apps/beta",
                  cid: "bafybeta",
                  kind: "bundle",
                  status: "ok",
                  issue: null,
                },
              ],
        bindings:
          bindingsOffset === 0
            ? [
                {
                  schema: "doc.v1",
                  path: "/ipab/open/doc.v1",
                  targetCid: "bafyunmatched",
                  kind: "directory",
                  status: "unregistered",
                  matchedAliases: [],
                  issue: null,
                },
              ]
            : [
                {
                  schema: "note.v1",
                  path: "/ipab/open/note.v1",
                  targetCid: "bafyalpha",
                  kind: "directory",
                  status: "matched",
                  matchedAliases: ["alpha"],
                  issue: null,
                },
              ],
        fallback: {
          present: true,
          path: "/ipab/open/fallback",
          targetCid: "bafyfb",
          kind: "directory",
          status: "unregistered",
          matchedAliases: [],
          issue: null,
        },
        totalApps: 2,
        appsOffset,
        appsLimit: 1,
        appsHasMore: appsOffset === 0,
        totalBindings: 2,
        bindingsOffset,
        bindingsLimit: 1,
        bindingsHasMore: bindingsOffset === 0,
        truncatedScan: true,
        checkedAt: "2026-04-20T00:00:00.000Z",
      });
    });

    let gwThrow = false;
    client.l1HostStatus.mockImplementation(() => {
      if (gwThrow) return Promise.reject(new Error("gw rpc failed"));
      return Promise.resolve({
        available: true,
        deviceId: "dev-edge",
        workbenchRunId: "run-edge",
        stateHash: "hash-edge",
        trustUnavailable: true,
        shutdownFence: true,
        watchdog: {
          state: "degraded",
          pid: null,
          restartCount: 3,
          shutdownFence: true,
          kernelReachable: false,
          kernelVersion: null,
          kernelBoot: null,
        },
        gateway: {
          enabled: null,
          state: "degraded",
          listening: false,
          endpoint: null,
          reason: "listener pending",
          lastSuccessAt: null,
          members: [],
          membersAvailable: false,
        },
        events: {
          available: false,
          mode: "sse",
          version: 0,
          connected: false,
          stale: true,
          servicesVersion: 0,
          activitiesVersion: 0,
          gatewayVersion: 0,
          lastCursor: null,
          lastEventAt: null,
          lastError: "disconnected",
        },
        checkedAt: "2026-04-20T00:00:00.000Z",
      });
    });

    const container = await mountConsole(client, 0, true);

    await click(findButtons(container, "Apps & Bindings")[0]!);
    expect(container.textContent).toContain("Namespace scan reached entry cap");
    expect(container.textContent).toContain("alpha");
    await click(findButtons(container, "Load More Apps")[0]!);
    expect(container.textContent).toContain("beta");
    await click(findButtons(container, "Load More Bindings")[0]!);
    expect(container.textContent).toContain("note.v1");

    appsThrow = true;
    await click(findButtons(container, "Refresh")[1]!);
    expect(container.textContent).toContain("apps scan failed");

    await click(findButtons(container, "Gateway")[0]!);
    expect(container.textContent).toContain("unknown");
    expect(container.textContent).toContain("listener pending");

    gwThrow = true;
    await click(findButtons(container, "Refresh Host Status")[0]!);
    expect(container.textContent).toContain("gw rpc failed");
    await click(findButtons(container, "Retry")[0]!);
    expect(container.textContent).toContain("gw rpc failed");
  });

  it("WI99: resumes wait cursor with snapshotTail, handles gapDetected reset + reload, and stops on terminal", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      const origActivities = client.l1Activities.getMockImplementation()!;
      const waitCalls: Array<Record<string, unknown>> = [];
      let waitStep = 0;
      let inspectCount = 0;

      client.l1Activities.mockImplementation((req) => {
        if (req.action === "inspect") {
          inspectCount += 1;
          return origActivities(req);
        }
        if (req.action === "wait") {
          waitCalls.push({ ...req });
          waitStep += 1;
          if (waitStep === 1) {
            return Promise.resolve({
              action: "wait",
              available: true,
              activityId: "act-1",
              events: [
                {
                  seq: 5,
                  kind: "activity.note_updated",
                  at: "2026-01-01T00:00:05Z",
                  submissionId: null,
                  reason: "note v1",
                },
              ],
              nextSeq: 5,
              snapshotTail: 7,
              hasMore: true,
              gapDetected: false,
              timedOut: false,
              terminated: false,
              reason: null,
              checkedAt: "2026-01-01T00:00:05Z",
            });
          }
          if (waitStep === 2) {
            return Promise.resolve({
              action: "wait",
              available: true,
              activityId: "act-1",
              events: [
                {
                  seq: 5,
                  kind: "activity.note_updated",
                  at: "2026-01-01T00:00:05Z",
                  submissionId: null,
                  reason: "dup",
                },
                {
                  seq: 10,
                  kind: "activity.resynced",
                  at: "2026-01-01T00:00:10Z",
                  submissionId: null,
                  reason: null,
                },
              ],
              nextSeq: 0,
              snapshotTail: 0,
              hasMore: false,
              gapDetected: true,
              timedOut: false,
              terminated: false,
              reason: "cursor expired",
              checkedAt: "2026-01-01T00:00:06Z",
            });
          }
          if (waitStep === 3) {
            return Promise.resolve({
              action: "wait",
              available: true,
              activityId: "act-1",
              events: [],
              nextSeq: 0,
              snapshotTail: 0,
              hasMore: false,
              gapDetected: true,
              timedOut: false,
              terminated: true,
              reason: null,
              checkedAt: "2026-01-01T00:00:12Z",
            });
          }
          return Promise.reject(new Error("ACTIVITY_NOT_FOUND"));
        }
        return origActivities(req);
      });

      const container = await mountConsole(client, 0, true);
      await click(findButtons(container, "Activities")[0]!);
      await click(findButtons(container, "Inspect")[0]!);

      // Step 1 returned hasMore=true -> immediate drain (0ms) with afterSeq=5, snapshotTail=7
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      // Step 2 returned gapDetected=true -> shows notice, resets cursor to 0, reloads detail, polls again after 150ms
      expect(
        container.querySelector('[data-testid="activity-wait-gap-notice"]'),
      ).not.toBeNull();
      expect(waitCalls.length).toBeGreaterThanOrEqual(2);
      expect(waitCalls[1]).toMatchObject({
        action: "wait",
        activityId: "act-1",
        afterSeq: 5,
        snapshotTail: 7,
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(waitCalls.length).toBe(3);
      expect(waitCalls[2]).toMatchObject({
        action: "wait",
        activityId: "act-1",
      });
      expect(waitCalls[2]!.afterSeq).toBeUndefined();
      expect(inspectCount).toBeGreaterThanOrEqual(2);
      // Step 3 returned terminated=true -> watch stopped, no 4th call
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(waitCalls.length).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("WI100: keeps L1 Host backoff polling active with indicator on Services/Activities/Gateway even when Kernel SSE is healthy", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      const origServices = client.l1Services.getMockImplementation()!;
      let serviceListCalls = 0;
      client.l1Services.mockImplementation((req) => {
        if (req.action === "list") {
          serviceListCalls += 1;
        }
        return origServices(req);
      });

      // pollIntervalMs = 2000, Kernel SSE in default mock is mode="sse", connected=true, stale=false
      const container = await mountConsole(client, 2000, true);
      await click(findButtons(container, "Services")[0]!);

      expect(
        container.querySelector('[data-testid="l1-host-polling-indicator"]'),
      ).not.toBeNull();
      const initialCalls = serviceListCalls;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6500);
      });
      expect(serviceListCalls).toBeGreaterThan(initialCalls);

      await click(findButtons(container, "Gateway")[0]!);
      expect(
        container.querySelector('[data-testid="l1-host-polling-indicator"]'),
      ).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { pages: 2, order: ["Apps", "Bindings"] },
    { pages: 2, order: ["Bindings", "Apps"] },
    { pages: 3, order: ["Apps", "Bindings", "Apps", "Bindings"] },
  ] as const)(
    "paginates $pages pages independently in order $order",
    async ({ pages, order }) => {
      const client = createMockClient();
      const baseline = await client.l1AppsBindings();
      const headCid = "bafy-pagination";
      client.l1AppsBindings.mockImplementation((req) => {
        const appsOffset = req?.appsOffset ?? 0;
        const bindingsOffset = req?.bindingsOffset ?? 0;
        return Promise.resolve({
          ...baseline,
          headCid,
          apps: [
            {
              name: `app-${appsOffset}`,
              path: `/ipab/apps/app-${appsOffset}`,
              cid: "bafyapp",
              kind: "bundle",
              status: "ok",
              issue: null,
            },
          ],
          totalApps: pages,
          appsOffset,
          appsLimit: 1,
          appsHasMore: appsOffset + 1 < pages,
          bindings: [
            {
              schema: `schema-${bindingsOffset}`,
              path: `/ipab/open/schema-${bindingsOffset}`,
              targetCid: "bafyapp",
              kind: "bundle",
              status: "matched",
              matchedAliases: ["app-0"],
              issue: null,
            },
          ],
          totalBindings: pages,
          bindingsOffset,
          bindingsLimit: 1,
          bindingsHasMore: bindingsOffset + 1 < pages,
        });
      });

      const container = await mountConsole(client);
      await click(findButtons(container, "Apps & Bindings")[0]!);
      const names = (table: string) =>
        Array.from(
          container.querySelectorAll(
            `[data-testid="${table}"] tbody td:first-child`,
          ),
          (cell) => cell.textContent,
        );
      const shown = { Apps: 1, Bindings: 1 };
      for (const list of order) {
        await click(findButtons(container, `Load More ${list}`)[0]!);
        expect(client.l1AppsBindings).toHaveBeenLastCalledWith({
          root: headCid,
          appsOffset: list === "Apps" ? shown.Apps : 0,
          bindingsOffset: list === "Bindings" ? shown.Bindings : 0,
        });
        shown[list]++;
        expect(names("registered-apps-table")).toEqual(
          Array.from({ length: shown.Apps }, (_, i) => `app-${i}`),
        );
        expect(names("schema-bindings-table")).toEqual(
          Array.from({ length: shown.Bindings }, (_, i) => `schema-${i}`),
        );
        expect(findButtons(container, "Load More Apps")).toHaveLength(
          shown.Apps < pages ? 1 : 0,
        );
        expect(findButtons(container, "Load More Bindings")).toHaveLength(
          shown.Bindings < pages ? 1 : 0,
        );
        expect(
          container.querySelector('[data-testid="apps-bindings-head"]')
            ?.textContent,
        ).toBe(`Root ${headCid}`);
      }
    },
  );

  it("WI101: renews latest Content head on Apps & Bindings refresh and pins active headCid across Load More pages", async () => {
    const client = createMockClient();
    const appsCalls: Array<Record<string, unknown>> = [];
    let headCall = 0;

    client.l1AppsBindings.mockImplementation((req) => {
      appsCalls.push({ ...(req ?? {}) });
      const requestedRoot = req?.root ?? null;
      const appsOffset = req?.appsOffset ?? 0;
      const bindingsOffset = req?.bindingsOffset ?? 0;
      if (!requestedRoot) {
        headCall += 1;
      }
      const headCid =
        requestedRoot ?? (headCall === 1 ? "bafyhead-v1" : "bafyhead-v2");
      return Promise.resolve({
        headCid,
        apps: [
          {
            name: appsOffset === 0 ? `app-${headCid}-1` : `app-${headCid}-2`,
            path: `/ipab/apps/app-${headCid}-${appsOffset === 0 ? "1" : "2"}`,
            cid: "bafyapp1",
            kind: "bundle",
            status: "ok",
            issue: null,
          },
        ],
        totalApps: 2,
        appsOffset,
        appsLimit: 1,
        appsHasMore: appsOffset === 0,
        bindings: [
          {
            schema:
              bindingsOffset === 0
                ? `schema-${headCid}-1`
                : `schema-${headCid}-2`,
            path: `/ipab/open/schema-${headCid}-${bindingsOffset === 0 ? "1" : "2"}`,
            targetCid: "bafyapp1",
            kind: "bundle",
            status: "matched",
            matchedAliases: ["app-1"],
            issue: null,
          },
        ],
        totalBindings: 2,
        bindingsOffset,
        bindingsLimit: 1,
        bindingsHasMore: bindingsOffset === 0,
        fallback: {
          present: false,
          path: "/ipab/open/fallback",
          targetCid: null,
          kind: null,
          status: "unset",
          matchedAliases: [],
          issue: null,
        },
        warnings: [],
        truncatedScan: false,
        checkedAt: "2026-01-01T00:00:00Z",
      });
    });

    const container = await mountConsole(client, 0, true);
    await click(findButtons(container, "Apps & Bindings")[0]!);
    expect(appsCalls[0]?.["root"]).toBeNull();
    expect(container.textContent).toContain("app-bafyhead-v1-1");

    // Load More Apps pins bafyhead-v1
    await click(findButtons(container, "Load More Apps")[0]!);
    expect(appsCalls[1]?.["root"]).toBe("bafyhead-v1");
    expect(container.textContent).toContain("app-bafyhead-v1-2");

    // Refresh renews head (root: null -> bafyhead-v2)
    await click(findButtons(container, "Refresh")[1]!);
    expect(appsCalls[2]?.["root"]).toBeNull();
    expect(container.textContent).toContain("app-bafyhead-v2-1");

    // Load More Bindings pins renewed bafyhead-v2
    await click(findButtons(container, "Load More Bindings")[0]!);
    expect(appsCalls[3]?.["root"]).toBe("bafyhead-v2");
    expect(container.textContent).toContain("schema-bafyhead-v2-2");
  });

  it("WI102: renders Gateway lastSuccessAt and remote members table", async () => {
    const client = createMockClient();
    const baseStatus = await client.l1HostStatus();
    if (!baseStatus.available) throw new Error("expected available");
    let gwCall = 0;
    client.l1HostStatus.mockImplementation(() => {
      gwCall += 1;
      if (gwCall === 1) {
        return Promise.resolve({
          ...baseStatus,
          gateway: {
            ...baseStatus.gateway,
            lastSuccessAt: "2026-01-01T00:00:00Z",
            membersAvailable: true,
            members: [
              {
                deviceId: "peer-remote-1",
                authorized: true,
                connected: true,
                activeConnections: 1,
                activeStreams: 2,
                lastSuccessAt: "2026-01-01T00:00:00Z",
              },
              {
                deviceId: "peer-remote-2",
                authorized: false,
                connected: false,
                activeConnections: 0,
                activeStreams: 0,
                lastSuccessAt: null,
              },
            ],
          },
        });
      }
      return Promise.resolve({
        ...baseStatus,
        gateway: {
          ...baseStatus.gateway,
          lastSuccessAt: null,
          membersAvailable: true,
          members: [],
        },
      });
    });

    const container = await mountConsole(client, 0, true);
    await click(findButtons(container, "Gateway")[0]!);

    expect(
      container.querySelector('[data-testid="gateway-last-success"]')
        ?.textContent,
    ).toContain("2026-01-01T00:00:00Z");
    const table = container.querySelector(
      '[data-testid="gateway-members-table"]',
    );
    expect(table).not.toBeNull();
    expect(table?.textContent).toContain("peer-remote-1");
    expect(table?.textContent).toContain("connected");
    expect(table?.textContent).toContain("peer-remote-2");
    expect(table?.textContent).toContain("disconnected");
    expect(table?.textContent).toContain("never");

    // Refresh into empty configured members state
    await click(findButtons(container, "Refresh Host Status")[0]!);
    expect(container.textContent).toContain("No remote members configured.");
  });

  it("WI103: discards late loadMoreLogs and loadMoreNoteHistory responses when switching from activity A to B", async () => {
    const client = createMockClient();
    const origActivities = client.l1Activities.getMockImplementation()!;
    let resolveALogs:
      | ((v: Awaited<ReturnType<ConsoleClientPort["l1Activities"]>>) => void)
      | null = null;
    let resolveAHistory:
      | ((v: Awaited<ReturnType<ConsoleClientPort["l1Activities"]>>) => void)
      | null = null;

    const makeActivity = (id: string) => ({
      activityId: id,
      appCid: `bafy-${id}`,
      targetId: `/${id}`,
      lifecycle: "active",
      processState: "running",
      linkState: "attached",
      operationState: "idle",
      attachmentCount: 1,
      activeRunStatus: "running",
      sessionId: `sess-${id}`,
      detachedSince: null,
      lastInteractionAt: "2026-01-01T00:01:00Z",
      updatedAt: "2026-01-01T00:01:00Z",
    });

    client.l1Activities.mockImplementation((req) => {
      if (req.action === "list") {
        return Promise.resolve({
          action: "list",
          available: true,
          activities: [makeActivity("act-A"), makeActivity("act-B")],
          total: 2,
          offset: 0,
          limit: 25,
          hasMore: false,
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      if (req.action === "inspect") {
        const id = req.activityId;
        return Promise.resolve({
          action: "inspect",
          available: true,
          activity: {
            ...makeActivity(id),
            createdAt: "2026-01-01T00:00:00Z",
            activeRun: null,
            attachments: [],
            note: {
              activityId: id,
              version: 2,
              text: `Current note for ${id}`,
              textTruncated: false,
              author: "agent",
              operationId: "op-2",
              updatedAt: "2026-01-01T00:02:00Z",
            },
            noteAvailable: true,
            noteError: null,
          },
          checkedAt: "2026-01-01T00:00:00Z",
        });
      }
      if (req.action === "note_history") {
        const id = req.activityId;
        const offset = req.offset ?? 0;
        if (id === "act-A" && offset > 0) {
          return new Promise((resolve) => {
            resolveAHistory = resolve;
          });
        }
        return Promise.resolve({
          action: "note_history",
          available: true,
          activityId: id,
          entries: [
            {
              version: 1,
              text: `History v1 for ${id}`,
              textTruncated: false,
              author: "agent",
              operationId: "op-1",
              createdAt: "2026-01-01T00:01:00Z",
            },
          ],
          total: 2,
          offset: 0,
          limit: 20,
          hasMore: true,
          checkedAt: "2026-01-01T00:02:00Z",
        });
      }
      if (req.action === "read_logs") {
        const id = req.activityId;
        if (id === "act-A" && req.offset !== undefined && req.offset !== null) {
          return new Promise((resolve) => {
            resolveALogs = resolve;
          });
        }
        return Promise.resolve({
          action: "read_logs",
          available: true,
          activityId: id,
          first: "10",
          next: "20",
          end: "20",
          byteLength: 12,
          gapDetected: false,
          hasMore: true,
          text: `Initial log for ${id}\n`,
          checkedAt: "2026-01-01T00:02:00Z",
        });
      }
      return origActivities(req);
    });

    const container = await mountConsole(client, 0, true);
    await click(findButtons(container, "Activities")[0]!);
    await click(findButtons(container, "Inspect")[0]!);
    expect(container.textContent).toContain("Initial log for act-A");

    // Start in-flight older logs + note history pagination on act-A
    const loadOlderBtn = findButtons(container, "Load More Logs")[0]!;
    const loadMoreHistoryBtn = findButtons(container, "Load More History")[0]!;
    await act(async () => {
      loadOlderBtn.click();
      loadMoreHistoryBtn.click();
      await Promise.resolve();
    });
    expect(resolveALogs).not.toBeNull();
    expect(resolveAHistory).not.toBeNull();

    // Switch to act-B before act-A's late pages resolve
    await click(findButtons(container, "Inspect")[1]!);
    expect(container.textContent).toContain("Initial log for act-B");
    expect(container.textContent).toContain("History v1 for act-B");

    // Now resolve act-A's late responses -> must NOT mix into act-B
    await act(async () => {
      resolveALogs!({
        action: "read_logs",
        available: true,
        activityId: "act-A",
        first: "0",
        next: "10",
        end: "20",
        byteLength: 18,
        gapDetected: false,
        hasMore: false,
        text: "STALE_LOG_FROM_A\n",
        checkedAt: "2026-01-01T00:03:00Z",
      });
      resolveAHistory!({
        action: "note_history",
        available: true,
        activityId: "act-A",
        entries: [
          {
            version: 0,
            text: "STALE_HISTORY_FROM_A",
            textTruncated: false,
            author: "agent",
            operationId: "op-0",
            createdAt: "2026-01-01T00:00:00Z",
          },
        ],
        total: 2,
        offset: 1,
        limit: 20,
        hasMore: false,
        checkedAt: "2026-01-01T00:03:00Z",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Initial log for act-B");
    expect(container.textContent).toContain("History v1 for act-B");
    expect(container.textContent).not.toContain("STALE_LOG_FROM_A");
    expect(container.textContent).not.toContain("STALE_HISTORY_FROM_A");
  });

  it("WI106: drains truncated activity wait page (20 of 21 events) through seq 21 terminal event and then stops polling", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      const origActivities = client.l1Activities.getMockImplementation()!;
      const waitCalls: Array<{
        afterSeq: number | undefined;
        snapshotTail: number | undefined;
      }> = [];
      const page1Events = Array.from({ length: 20 }, (_, idx) => ({
        seq: idx + 1,
        kind: "activity.updated",
        at: `2026-01-01T00:00:${String(idx + 1).padStart(2, "0")}Z`,
        submissionId: null,
        reason: `ev-${idx + 1}`,
      }));

      client.l1Activities.mockImplementation((req) => {
        if (req.action === "wait") {
          waitCalls.push({
            afterSeq: req.afterSeq,
            snapshotTail: req.snapshotTail,
          });
          if (waitCalls.length === 1) {
            return Promise.resolve({
              action: "wait",
              available: true,
              activityId: "act-1",
              events: page1Events,
              nextSeq: 20,
              snapshotTail: 21,
              hasMore: true,
              timedOut: false,
              terminated: false,
              gapDetected: false,
              reason: null,
              checkedAt: "2026-01-01T00:00:20Z",
            });
          }
          return Promise.resolve({
            action: "wait",
            available: true,
            activityId: "act-1",
            events: [
              {
                seq: 21,
                kind: "activity.terminated",
                at: "2026-01-01T00:00:21Z",
                submissionId: null,
                reason: "final-seq-21",
              },
            ],
            nextSeq: 21,
            snapshotTail: 21,
            hasMore: false,
            timedOut: false,
            terminated: true,
            gapDetected: false,
            reason: "activity stopped",
            checkedAt: "2026-01-01T00:00:21Z",
          });
        }
        return origActivities(req);
      });

      const container = await mountConsole(client, 0, true);
      await click(findButtons(container, "Activities")[0]!);
      await click(findButtons(container, "Inspect")[0]!);

      // Drain scheduled 0ms follow-up for seq 21
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(waitCalls).toHaveLength(2);
      expect(waitCalls[1]).toEqual({ afterSeq: 20, snapshotTail: 21 });
      expect(container.textContent).toContain("activity.terminated");
      expect(container.textContent).toContain("final-seq-21");

      // Advance well past normal 250ms loop interval; polling must stay stopped
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(waitCalls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      scenario: "unchanged head and pinned pages",
      changed: false,
      pinned: true,
    },
    { scenario: "changed head and pinned pages", changed: true, pinned: true },
    {
      scenario: "changed head on the first page",
      changed: true,
      pinned: false,
    },
  ])("Task 11: SSE recovery with $scenario", async ({ changed, pinned }) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const tracker = new ConsoleEventTracker({
      signal: controller.signal,
      initialReconnectMs: 2500,
      client: {
        async *subscribeEvents({ lastEventId, signal }) {
          yield {
            id: lastEventId ? "after-reconnect" : "before-disconnect",
            event: "session.stateChanged",
            data: {
              sessionId: "sess-run",
              appCid: "bafyapp1",
              argv: [],
              startedAt: "2026-01-01T00:00:00Z",
              state: { kind: "running" },
            },
          };
          if (!lastEventId) return;
          await new Promise<void>((resolve) => {
            if (signal?.aborted) resolve();
            else
              signal?.addEventListener(
                "abort",
                () => {
                  resolve();
                },
                { once: true },
              );
          });
        },
      },
    });

    try {
      const client = createMockClient();
      const overview = await client.kernelOverview();
      const page = await client.l1AppsBindings();
      const pinnedHead = page.headCid;
      let head = pinnedHead;
      client.events.mockImplementation(() =>
        Promise.resolve(tracker.snapshot()),
      );
      client.kernelOverview.mockImplementation(() =>
        Promise.resolve({
          ...overview,
          info: { ...overview.info, headCid: head },
          events: tracker.snapshot(),
        }),
      );
      client.l1AppsBindings.mockImplementation(
        ({ root, appsOffset = 0, bindingsOffset = 0 } = {}) => {
          const headCid = root ?? head;
          return Promise.resolve({
            ...page,
            headCid,
            apps: [
              {
                ...page.apps[0]!,
                name: `app-${headCid}-${appsOffset}`,
                path: `/apps/${appsOffset}`,
              },
            ],
            appsOffset,
            appsLimit: 1,
            totalApps: 3,
            appsHasMore: appsOffset < 2,
            bindings: [
              {
                ...page.bindings[0]!,
                schema: `schema-${headCid}-${bindingsOffset}`,
                path: `/bindings/${bindingsOffset}`,
              },
            ],
            bindingsOffset,
            bindingsLimit: 1,
            totalBindings: 3,
            bindingsHasMore: bindingsOffset < 2,
          });
        },
      );

      const container = await mountConsole(client, 1000);
      await click(findButtons(container, "Apps & Bindings")[0]!);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(
        container.querySelector('[data-poll-mode="sse-fallback"]'),
      ).not.toBeNull();
      const duringOutage = tracker.snapshot();
      if (pinned) {
        await click(findButtons(container, "Load More Apps")[0]!);
        await click(findButtons(container, "Load More Bindings")[0]!);
      }
      client.l1AppsBindings.mockClear();
      if (changed) head = "bafynewhead";

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      expect(tracker.snapshot()).toMatchObject({
        connected: true,
        lastCursor: "after-reconnect",
        contentVersion: duringOutage.contentVersion + 1,
        sessionsVersion: duringOutage.sessionsVersion + 2,
      });
      expect(
        container.querySelector('[data-poll-mode="sse-fallback"]'),
      ).toBeNull();
      const notice = () =>
        container.querySelector(
          '[data-testid="apps-bindings-newer-head-notice"]',
        );
      if (pinned) {
        expect(client.l1AppsBindings).not.toHaveBeenCalled();
        expect(container.textContent).toContain(`app-${pinnedHead}-1`);
        expect(container.textContent).toContain(`schema-${pinnedHead}-1`);
        if (changed) expect(notice()?.textContent).toContain(head);
        else expect(notice()).toBeNull();

        await click(findButtons(container, "Load More Apps")[0]!);
        expect(client.l1AppsBindings).toHaveBeenLastCalledWith({
          root: pinnedHead,
          appsOffset: 2,
          bindingsOffset: 0,
        });
        expect(container.textContent).toContain(`app-${pinnedHead}-2`);
        expect(container.textContent).toContain(`schema-${pinnedHead}-1`);
      }

      const overviewCalls = client.kernelOverview.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(70_000);
      });
      expect(client.kernelOverview).toHaveBeenCalledTimes(overviewCalls);

      if (changed) {
        if (pinned) await click(findButtons(container, "Refresh")[1]!);
        expect(client.l1AppsBindings).toHaveBeenLastCalledWith({
          root: null,
          appsOffset: 0,
          bindingsOffset: 0,
        });
        expect(container.textContent).toContain(`app-${head}-0`);
        expect(container.textContent).not.toContain(`app-${pinnedHead}`);
        expect(notice()).toBeNull();
      }
    } finally {
      await tracker.stop();
      vi.useRealTimers();
    }
  });

  it("WI107: runs indicated foreground backoff head checks for Apps & Bindings while Kernel SSE is down, preserves pinned pagination, and stops on recovery", async () => {
    vi.useFakeTimers();
    try {
      const client = createMockClient();
      const baseEvents = await client.events();
      const baseOverview = await client.kernelOverview();
      let sseDown = true;
      let latestHead = "bafyhead-outage-1";
      let headCheckCount = 0;
      const appsCalls: Array<Record<string, unknown>> = [];

      // Keep contentVersion fixed at 0 throughout the Kernel SSE outage
      client.events.mockImplementation(() =>
        Promise.resolve({
          ...baseEvents,
          connected: !sseDown,
          stale: sseDown,
          contentVersion: 0,
          sessionsVersion: 0,
          trustVersion: 0,
          lastEventAt: null,
          lastError: sseDown ? "Kernel SSE disconnected" : null,
          l1Available: true,
          l1Connected: !sseDown,
          l1Stale: sseDown,
          l1ServicesVersion: 0,
          l1ActivitiesVersion: 0,
          l1GatewayVersion: 0,
          l1LastEventAt: null,
          l1LastError: sseDown ? "Kernel SSE disconnected" : null,
        }),
      );

      client.kernelOverview.mockImplementation(() => {
        headCheckCount += 1;
        return Promise.resolve({
          ...baseOverview,
          info: {
            ...baseOverview.info,
            headCid: latestHead,
          },
          events: {
            ...baseOverview.events,
            connected: !sseDown,
            stale: sseDown,
            contentVersion: 0,
            lastError: sseDown ? "Kernel SSE disconnected" : null,
          },
        });
      });

      client.l1AppsBindings.mockImplementation((req) => {
        appsCalls.push({ ...(req ?? {}) });
        const requestedRoot = req?.root ?? null;
        const appsOffset = req?.appsOffset ?? 0;
        const bindingsOffset = req?.bindingsOffset ?? 0;
        const headCid = requestedRoot ?? latestHead;
        return Promise.resolve({
          headCid,
          apps: [
            {
              name: appsOffset === 0 ? `app-${headCid}-1` : `app-${headCid}-2`,
              path: `/ipab/apps/app-${headCid}-${appsOffset === 0 ? "1" : "2"}`,
              cid: "bafyapp1",
              kind: "bundle",
              status: "ok",
              issue: null,
            },
          ],
          totalApps: 2,
          appsOffset,
          appsLimit: 1,
          appsHasMore: appsOffset === 0,
          bindings: [
            {
              schema:
                bindingsOffset === 0
                  ? `schema-${headCid}-1`
                  : `schema-${headCid}-2`,
              path: `/ipab/open/schema-${headCid}-${bindingsOffset === 0 ? "1" : "2"}`,
              targetCid: "bafyapp1",
              kind: "bundle",
              status: "matched",
              matchedAliases: ["app-1"],
              issue: null,
            },
          ],
          totalBindings: 2,
          bindingsOffset,
          bindingsLimit: 1,
          bindingsHasMore: bindingsOffset === 0,
          fallback: {
            present: false,
            path: "/ipab/open/fallback",
            targetCid: null,
            kind: null,
            status: "unset",
            matchedAliases: [],
            issue: null,
          },
          warnings: [],
          truncatedScan: false,
          checkedAt: "2026-01-01T00:00:00Z",
        });
      });

      const container = await mountConsole(client, 2000, true);
      await click(findButtons(container, "Apps & Bindings")[0]!);

      // Indicator must be visible during Kernel SSE outage
      const indicator = container.querySelector(
        '[data-testid="l1-host-polling-indicator"]',
      );
      expect(indicator).not.toBeNull();
      expect(indicator?.getAttribute("data-poll-mode")).toBe("sse-fallback");
      expect(container.textContent).toContain("app-bafyhead-outage-1-1");

      // Advance backoff while head is unchanged -> head check runs, no full reload
      const callsBeforeSameHead = appsCalls.length;
      const headChecksBeforeSame = headCheckCount;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6500);
      });
      expect(headCheckCount).toBeGreaterThan(headChecksBeforeSame);
      expect(appsCalls.length).toBe(callsBeforeSameHead);

      // Now Content head changes while contentVersion stays 0 -> unpaginated view auto-refreshes
      latestHead = "bafyhead-outage-2";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(13000);
      });
      expect(container.textContent).toContain("app-bafyhead-outage-2-1");
      expect(
        container.querySelector(
          '[data-testid="apps-bindings-newer-head-notice"]',
        ),
      ).toBeNull();

      // Paginate (Load More Apps) to pin bafyhead-outage-2
      await click(findButtons(container, "Load More Apps")[0]!);
      expect(appsCalls[appsCalls.length - 1]?.["root"]).toBe(
        "bafyhead-outage-2",
      );
      expect(container.textContent).toContain("app-bafyhead-outage-2-2");

      // Content head advances again while paginated -> preserve pinned pages & show notice
      latestHead = "bafyhead-outage-3";
      const callsBeforePaginatedCheck = appsCalls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(25000);
      });
      expect(appsCalls.length).toBe(callsBeforePaginatedCheck);
      expect(
        container.querySelector(
          '[data-testid="apps-bindings-newer-head-notice"]',
        )?.textContent,
      ).toContain("bafyhead-outage-3");
      expect(container.textContent).toContain("app-bafyhead-outage-2-2");

      // Subsequent Load More Bindings still pins bafyhead-outage-2
      await click(findButtons(container, "Load More Bindings")[0]!);
      expect(appsCalls[appsCalls.length - 1]?.["root"]).toBe(
        "bafyhead-outage-2",
      );
      expect(container.textContent).toContain("Root bafyhead-outage-2");
      expect(container.textContent).toContain("app-bafyhead-outage-2-2");
      expect(container.textContent).toContain("schema-bafyhead-outage-2-2");
      expect(findButtons(container, "Load More Apps")).toHaveLength(0);
      expect(findButtons(container, "Load More Bindings")).toHaveLength(0);

      // Manual Refresh renews to bafyhead-outage-3 and clears notice
      await click(findButtons(container, "Refresh")[1]!);
      expect(appsCalls[appsCalls.length - 1]?.["root"]).toBeNull();
      expect(container.textContent).toContain("Root bafyhead-outage-3");
      expect(container.textContent).toContain("app-bafyhead-outage-3-1");
      expect(container.textContent).toContain("schema-bafyhead-outage-3-1");
      expect(container.textContent).not.toContain("app-bafyhead-outage-2-2");
      expect(container.textContent).not.toContain("schema-bafyhead-outage-2-2");
      expect(container.textContent).not.toContain("app-bafyhead-outage-3-2");
      expect(container.textContent).not.toContain("schema-bafyhead-outage-3-2");
      expect(findButtons(container, "Load More Apps")).toHaveLength(1);
      expect(findButtons(container, "Load More Bindings")).toHaveLength(1);
      expect(
        container.querySelector(
          '[data-testid="apps-bindings-newer-head-notice"]',
        ),
      ).toBeNull();

      // Recover Kernel SSE -> indicator disappears and head checks stop
      sseDown = false;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });
      expect(
        container.querySelector('[data-testid="l1-host-polling-indicator"]'),
      ).toBeNull();
      const headChecksAfterRecovery = headCheckCount;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(70000);
      });
      expect(headCheckCount).toBe(headChecksAfterRecovery);
    } finally {
      vi.useRealTimers();
    }
  });
});
