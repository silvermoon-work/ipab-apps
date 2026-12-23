// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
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
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  activeRoot = root;
  activeContainer = container;
  act(() => {
    root.render(<ConsoleApp client={client} pollIntervalMs={pollIntervalMs} />);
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
});
