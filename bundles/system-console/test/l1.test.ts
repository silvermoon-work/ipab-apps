import { randomUUID } from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { HostApiError, type OpenBytes } from "@ipab/host-client";
import { KernelApiError, type KernelClient } from "@ipab/kernel-client";
import { describe, expect, it, vi } from "vitest";
import { createSystemConsoleMcpServer } from "../src/server/app.js";
import type { SystemConsoleService } from "../src/server/host.js";
import {
  createReadOnlyL1Client,
  deriveL1EndpointFromKernelEndpoint,
  L1EventTracker,
  parseSseFrames,
  SystemConsoleL1Service,
  type ReadOnlyL1Client,
} from "../src/server/l1.js";
import {
  computeBackoffDelayMs,
  jsonUtf8ByteLength,
  maskOptionalText,
  maskSensitiveText,
  MAX_MCP_FRAME_BYTES,
  MAX_MCP_PAYLOAD_BYTES,
  POLL_BACKOFF_MAX_MS,
  POLL_BACKOFF_MIN_MS,
  truncateMaskedText,
  utf8ByteLength,
} from "../src/shared/redact.js";

function createOpenBytes(chunks: readonly string[]): OpenBytes {
  const encoder = new TextEncoder();
  const encoded = chunks.map((c) => encoder.encode(c));
  return {
    bytes: {
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        for (const chunk of encoded) {
          yield chunk;
        }
      },
    },
    cancel: vi.fn(),
  };
}

function createMockL1Client(): {
  client: ReadOnlyL1Client;
  mocks: {
    hostStatus: ReturnType<typeof vi.fn>;
    serviceList: ReturnType<typeof vi.fn>;
    serviceInspect: ReturnType<typeof vi.fn>;
    activityList: ReturnType<typeof vi.fn>;
    activityInspect: ReturnType<typeof vi.fn>;
    activityLogs: ReturnType<typeof vi.fn>;
    activityWait: ReturnType<typeof vi.fn<ReadOnlyL1Client["activityWait"]>>;
    noteGet: ReturnType<typeof vi.fn>;
    noteHistory: ReturnType<typeof vi.fn>;
    openEvents: ReturnType<typeof vi.fn<ReadOnlyL1Client["openEvents"]>>;
  };
} {
  const serviceView1 = {
    service: {
      serviceId: "svc-gateway",
      appCid: "bafysvc1",
      enabled: true,
      desired: "running",
      configRevision: 2,
      restartPolicy: "always",
      contractVersion: "1.0",
      argvTemplate: ["--port", "8080", "token=supersecret123456"],
      updatedAt: "2026-01-01T00:00:00Z",
    },
    runtime: {
      status: "running",
      consecutiveFailures: 0,
      totalRestarts: 1,
      nextRetryAt: null,
      lastError: "Bearer abcdefghijklmnop failed",
      runGeneration: 2,
      failureWindowStartedAt: null,
      updatedAt: "2026-01-01T00:01:00Z",
    },
    activeRun: {
      runId: "run-1",
      status: "running",
      sessionId: "sess-1",
      exitKind: null,
      exitCode: null,
      exitSignal: null,
      startedAt: "2026-01-01T00:00:00Z",
      endedAt: null,
    },
    activeGrant: {
      grantId: "grant-1",
      active: true,
      approvedEpoch: "2",
      revokedReason: null,
      createdAt: "2026-01-01T00:00:00Z",
    },
  };

  const serviceView2 = {
    service: {
      serviceId: "svc-indexer",
      appCid: "bafysvc2",
      enabled: false,
      desired: "stopped",
      configRevision: 1,
      restartPolicy: "on-failure",
      contractVersion: "1.0",
      argvTemplate: [],
      updatedAt: "2026-01-01T00:00:00Z",
    },
    runtime: {
      status: "stopped",
      consecutiveFailures: 0,
      totalRestarts: 0,
      nextRetryAt: null,
      lastError: null,
      runGeneration: 0,
      failureWindowStartedAt: null,
      updatedAt: "2026-01-01T00:00:00Z",
    },
    activeRun: null,
    activeGrant: null,
  };

  const activityView1 = {
    activity: {
      activityId: "act-1",
      appCid: "bafyact1",
      targetId: "/notes/1",
      lifecycle: "active",
      processState: "running",
      linkState: "detached",
      operationState: "idle",
      lastInteractionAt: "2026-01-01T00:05:00Z",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:05:00Z",
    },
    activeRun: {
      runId: "run-a1",
      status: "running",
      sessionId: "sess-a1",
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
  };

  const logBase64Url = Buffer.from(
    "boot ok authorization=secretvalue123\n",
    "utf8",
  ).toString("base64url");

  const mocks = {
    hostStatus: vi.fn().mockResolvedValue({
      deviceId: "dev-1",
      workbenchRunId: "wb-1",
      stateHash: "hash-abc",
      trustUnavailable: false,
      shutdownFence: false,
      watchdog: {
        state: "running",
        pid: 9999,
        restartCount: 0,
        shutdownFence: false,
      },
      kernel: {
        abiVersion: "1.0.0",
        implementation: { name: "ipab-kernel", version: "0.3.0" },
      },
      gateway: {
        enabled: true,
        state: "running",
        listening: true,
        reason: null,
        endpoint:
          "https://user:secretpass@gw.example.com:8443/api?token=topsecret",
      },
    }),
    serviceList: vi.fn().mockResolvedValue({
      services: [serviceView2, serviceView1],
    }),
    serviceInspect: vi.fn().mockResolvedValue(serviceView1),
    activityList: vi.fn().mockResolvedValue({
      activities: [activityView1],
    }),
    activityInspect: vi.fn().mockResolvedValue(activityView1),
    activityLogs: vi.fn().mockResolvedValue({
      first: "10",
      next: "47",
      end: "60",
      data: logBase64Url,
    }),
    activityWait: vi.fn<ReadOnlyL1Client["activityWait"]>().mockResolvedValue({
      activityId: "act-1",
      events: [
        {
          seq: 1,
          kind: "activity.updated",
          activityId: "act-1",
          at: "2026-01-01T00:00:01Z",
          submissionId: null,
          reason: "status changed",
        },
      ],
      nextSeq: 1,
      snapshotTail: 1,
      hasMore: false,
      timedOut: false,
      terminated: false,
      reason: null,
    }),
    noteGet: vi.fn().mockResolvedValue({
      activityId: "act-1",
      version: 3,
      text: "Handoff note with Bearer secret_token_12345678",
      author: "agent-a",
      operationId: "op-3",
      updatedAt: "2026-01-01T00:06:00Z",
    }),
    noteHistory: vi.fn().mockResolvedValue({
      entries: [
        {
          version: 1,
          text: "Initial note",
          author: "agent-a",
          operationId: "op-1",
          createdAt: "2026-01-01T00:01:00Z",
        },
        {
          version: 2,
          text: "Updated note password=mysecretpw",
          author: "agent-b",
          operationId: "op-2",
          createdAt: "2026-01-01T00:04:00Z",
        },
      ],
    }),
    openEvents: vi
      .fn<ReadOnlyL1Client["openEvents"]>()
      .mockImplementation(() =>
        Promise.resolve(
          createOpenBytes([
            'id: 1\nevent: service.updated\ndata: {"topic":"service.updated"}\n\n',
            'id: 2\nevent: activity.note_updated\ndata: {"topic":"activity.note_updated"}\n\n',
            'id: 3\nevent: gateway.changed\ndata: {"topic":"gateway.changed"}\n\n',
          ]),
        ),
      ),
  };

  return {
    client: mocks,
    mocks,
  };
}

describe("redact utilities", { tags: ["unit"] }, () => {
  it("masks bearer tokens, JWTs, URL credentials, query secrets, and inline secrets", () => {
    expect(maskSensitiveText("")).toBe("");
    expect(maskOptionalText(null)).toBeNull();
    expect(maskOptionalText(undefined)).toBeNull();

    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signature123456";
    expect(maskSensitiveText(`auth ${jwt}`)).toBe("auth [REDACTED_JWT]");
    expect(maskSensitiveText("Bearer abcdefgh123456")).toBe(
      "Bearer [REDACTED]",
    );

    const url =
      "https://user:pass@example.com/cap/supersecrettoken123?token=abc&x=1";
    const maskedUrl = maskSensitiveText(url);
    expect(maskedUrl).not.toContain("pass");
    expect(maskedUrl).not.toContain("supersecrettoken123");
    expect(maskedUrl).not.toContain("=abc");
    expect(maskedUrl).toContain("x=1");

    const inline = maskSensitiveText("api_key=my_secret_key_value safe=hello");
    expect(inline).toContain("[REDACTED]");
    expect(inline).not.toContain("my_secret_key_value");
    expect(inline).toContain("safe=hello");
  });

  it("truncates masked text and computes bounded jittered backoff", () => {
    expect(truncateMaskedText(null, 10)).toEqual({
      text: null,
      truncated: false,
    });
    const trunc = truncateMaskedText("hello world", 6);
    expect(trunc.truncated).toBe(true);
    expect(trunc.text).toBe("hello…");

    const intact = truncateMaskedText("hello", 10);
    expect(intact.truncated).toBe(false);
    expect(intact.text).toBe("hello");

    expect(utf8ByteLength("abc")).toBe(3);
    expect(jsonUtf8ByteLength({ a: 1 })).toBe(7);

    expect(computeBackoffDelayMs(0, () => 0.5)).toBe(POLL_BACKOFF_MIN_MS);
    expect(computeBackoffDelayMs(0, () => 0)).toBe(POLL_BACKOFF_MIN_MS);
    expect(computeBackoffDelayMs(10, () => 1)).toBe(POLL_BACKOFF_MAX_MS);
    expect(computeBackoffDelayMs(10, () => 0)).toBeGreaterThanOrEqual(
      Math.round(POLL_BACKOFF_MAX_MS * 0.8),
    );
  });
});

describe("L1 endpoint derivation & SSE parsing", { tags: ["unit"] }, () => {
  it("derives sibling L1 endpoint from local Windows pipe or Unix socket and rejects remote URLs", () => {
    const h64 = "a".repeat(64);
    const h32 = "b".repeat(32);

    expect(deriveL1EndpointFromKernelEndpoint(undefined)).toBeNull();
    expect(deriveL1EndpointFromKernelEndpoint("   ")).toBeNull();
    expect(
      deriveL1EndpointFromKernelEndpoint(`\\\\.\\pipe\\ipab-${h64}-${h32}`),
    ).toBe(`\\\\.\\pipe\\ipab-host-${h64}-${h32}`);
    expect(deriveL1EndpointFromKernelEndpoint(`/tmp/ipab/${h32}.sock`)).toBe(
      `/tmp/ipab/${h32}-host.sock`,
    );
    expect(
      deriveL1EndpointFromKernelEndpoint("http://127.0.0.1:4100"),
    ).toBeNull();
    expect(
      deriveL1EndpointFromKernelEndpoint("https://remote.example.com"),
    ).toBeNull();
  });

  it("parses SSE frames including multi-line data, comments, and CRLF", async () => {
    const ac = new AbortController();
    const frames = [];
    for await (const frame of parseSseFrames(
      createOpenBytes([
        ": keep-alive comment\r\n",
        "id: 10\r\nevent: service.updated\r\ndata: line1\r\ndata: line2\r\n\r\n",
        "data: bare\n\n",
      ]),
      ac.signal,
    )) {
      frames.push(frame);
    }
    expect(frames).toHaveLength(2);
    expect(frames[0]).toEqual({
      id: "10",
      event: "service.updated",
      data: "line1\nline2",
    });
    expect(frames[1]).toEqual({
      id: null,
      event: null,
      data: "bare",
    });
  });

  it("tracks L1 SSE invalidation versions per domain and handles gap/errors", async () => {
    const ac = new AbortController();
    let call = 0;
    const tracker = new L1EventTracker({
      available: true,
      signal: ac.signal,
      initialReconnectMs: 5,
      maxReconnectMs: 20,
    });
    tracker.start({
      openEvents: vi.fn().mockImplementation(() => {
        call += 1;
        if (call === 1) {
          return Promise.resolve(
            createOpenBytes([
              'id: 1\nevent: service.updated\ndata: {"topic":"service.updated"}\n\n',
              'id: 2\nevent: activity.updated\ndata: {"topic":"activity.updated"}\n\n',
              'id: 3\nevent: gateway.updated\ndata: {"topic":"gateway.updated"}\n\n',
            ]),
          );
        }
        if (call === 2) {
          return Promise.resolve(
            createOpenBytes([
              'id: 4\nevent: events.gap\ndata: {"topic":"events.gap"}\n\n',
            ]),
          );
        }
        ac.abort();
        return Promise.reject(
          new HostApiError("events.invalidCursor", "bad cursor"),
        );
      }),
    });

    await tracker.waitForExit();
    const snap = tracker.snapshot();
    expect(snap.available).toBe(true);
    expect(snap.servicesVersion).toBeGreaterThanOrEqual(2);
    expect(snap.activitiesVersion).toBeGreaterThanOrEqual(2);
    expect(snap.gatewayVersion).toBeGreaterThanOrEqual(2);
    expect(snap.stale).toBe(true);
  });

  it("reports unavailable L1EventTracker when L0-only", () => {
    const ac = new AbortController();
    const tracker = new L1EventTracker({
      available: false,
      signal: ac.signal,
    });
    const snap = tracker.snapshot();
    expect(snap.available).toBe(false);
    expect(snap.mode).toBe("unavailable");
  });
});

describe("SystemConsoleL1Service", { tags: ["unit"] }, () => {
  it("projects hostStatus, services, activities, logs, noteHistory, and bounded wait with redaction", async () => {
    const ac = new AbortController();
    const { client } = createMockL1Client();
    const tracker = new L1EventTracker({ available: true, signal: ac.signal });
    const kernelClient = {
      kernel: {
        inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead1" }),
      },
      content: {
        list: vi.fn().mockResolvedValue({ entries: [], next: null }),
      },
    } as unknown as KernelClient;

    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: client,
      l1Events: tracker,
      signal: ac.signal,
    });

    // hostStatus redacts gateway endpoint credentials
    const host = await svc.hostStatus();
    expect(host.available).toBe(true);
    if (host.available) {
      expect(host.deviceId).toBe("dev-1");
      expect(host.gateway.endpoint).not.toContain("secretpass");
      expect(host.gateway.endpoint).not.toContain("topsecret");
      expect(host.watchdog.kernelReachable).toBe(true);
    }

    // services list & inspect (sorted by serviceId, redacts argv & lastError)
    const svcList = await svc.services({ action: "list", offset: 0, limit: 1 });
    expect(svcList.action).toBe("list");
    expect(svcList.available).toBe(true);
    if (svcList.action === "list" && svcList.available) {
      expect(svcList.services).toHaveLength(1);
      expect(svcList.services[0]?.serviceId).toBe("svc-gateway");
      expect(svcList.services[0]?.lastError).toContain("[REDACTED]");
      expect(svcList.hasMore).toBe(true);
    }

    const svcDetail = await svc.services({
      action: "inspect",
      serviceId: "svc-gateway",
    });
    expect(svcDetail.available).toBe(true);
    if (svcDetail.action === "inspect" && svcDetail.available) {
      expect(svcDetail.service.argvTemplate.join(" ")).not.toContain(
        "supersecret123456",
      );
      expect(svcDetail.service.activeGrant?.grantId).toBe("grant-1");
    }

    // activities list, inspect, read_logs, note_history, wait
    const actList = await svc.activities({ action: "list" });
    expect(actList.available).toBe(true);
    if (actList.action === "list" && actList.available) {
      expect(actList.activities[0]?.detachedSince).toBe("2026-01-01T00:05:00Z");
    }
    expect(actList).toMatchObject({
      activities: [{ activityId: "act-1", targetId: "/notes/1" }],
    });

    const actInspect = await svc.activities({
      action: "inspect",
      activityId: "act-1",
    });
    expect(actInspect.available).toBe(true);
    if (actInspect.action === "inspect" && actInspect.available) {
      expect(actInspect.activity.note.text).toContain("[REDACTED]");
      expect(actInspect.activity.note.text).not.toContain(
        "secret_token_12345678",
      );
    }
    expect(actInspect).toMatchObject({
      activity: { activityId: "act-1", targetId: "/notes/1" },
    });

    const actLogs = await svc.activities({
      action: "read_logs",
      activityId: "act-1",
      offset: "0",
      limit: 1024,
    });
    expect(actLogs.available).toBe(true);
    if (actLogs.action === "read_logs" && actLogs.available) {
      expect(actLogs.gapDetected).toBe(true);
      expect(actLogs.hasMore).toBe(true);
      expect(actLogs.text).toContain("[REDACTED]");
      expect(actLogs.text).not.toContain("secretvalue123");
    }

    const actNotes = await svc.activities({
      action: "note_history",
      activityId: "act-1",
    });
    expect(actNotes.available).toBe(true);
    if (actNotes.action === "note_history" && actNotes.available) {
      expect(actNotes.entries[0]?.version).toBe(2);
      expect(actNotes.entries[0]?.text).not.toContain("mysecretpw");
    }

    const actWait = await svc.activities({
      action: "wait",
      activityId: "act-1",
      afterSeq: 0,
      timeoutMs: 200,
    });
    expect(actWait.available).toBe(true);
    if (actWait.action === "wait" && actWait.available) {
      expect(actWait.events.length).toBeGreaterThan(0);
      expect(actWait.nextSeq).toBeGreaterThan(0);
    }
  });

  it("degrades gracefully in L0-only mode (l1Client = null)", async () => {
    const ac = new AbortController();
    const tracker = new L1EventTracker({ available: false, signal: ac.signal });
    const kernelClient = {
      kernel: {
        inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead1" }),
      },
      content: {
        list: vi.fn().mockResolvedValue({ entries: [], next: null }),
      },
    } as unknown as KernelClient;

    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: null,
      l1Events: tracker,
      signal: ac.signal,
    });

    const host = await svc.hostStatus();
    expect(host.available).toBe(false);

    const svcs = await svc.services({ action: "list" });
    expect(svcs.available).toBe(false);

    const acts = await svc.activities({ action: "list" });
    expect(acts.available).toBe(false);
  });

  it("scans /ipab/apps/* and /ipab/open/* against a pinned root CID with cross-checks", async () => {
    const ac = new AbortController();
    const tracker = new L1EventTracker({ available: false, signal: ac.signal });
    const listMock = vi
      .fn()
      .mockImplementation((req: { target: { root: string; path: string } }) => {
        if (req.target.path === "/ipab/apps") {
          return Promise.resolve({
            entries: [
              { name: "console", kind: "bundle", cid: "bafyapp1" },
              { name: "bad-entry", kind: "file", cid: "bafybad" },
            ],
            next: null,
          });
        }
        if (req.target.path === "/ipab/open") {
          return Promise.resolve({
            entries: [
              { name: "fallback", kind: "bundle", cid: "bafyapp1" },
              { name: "schemas", kind: "directory", cid: "bafyschemas" },
              { name: "direct.v1", kind: "bundle", cid: "bafyunreg" },
            ],
            next: null,
          });
        }
        if (req.target.path === "/ipab/open/schemas") {
          return Promise.resolve({
            entries: [
              { name: "note.v1", kind: "bundle", cid: "bafyapp1" },
              { name: "broken.v1", kind: "file", cid: "bafyfile" },
            ],
            next: null,
          });
        }
        return Promise.reject(
          new KernelApiError({
            code: "content.notFound",
            message: "missing",
            detail: null,
            httpStatus: 404,
          }),
        );
      });

    const kernelClient = {
      kernel: {
        inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead1" }),
      },
      content: { list: listMock },
    } as unknown as KernelClient;

    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: null,
      l1Events: tracker,
      signal: ac.signal,
    });

    const result = await svc.appsBindings();
    expect(result.headCid).toBe("bafyhead1");
    expect(result.apps).toEqual([
      {
        name: "bad-entry",
        path: "/ipab/apps/bad-entry",
        cid: "bafybad",
        kind: "file",
        status: "mismatch",
        issue: "Expected bundle node under /ipab/apps, found file.",
      },
      {
        name: "console",
        path: "/ipab/apps/console",
        cid: "bafyapp1",
        kind: "bundle",
        status: "ok",
        issue: null,
      },
    ]);
    expect(result.fallback.status).toBe("matched");
    expect(result.fallback.matchedAliases).toEqual(["console"]);
    expect(result.bindings.find((b) => b.schema === "note.v1")?.status).toBe(
      "matched",
    );
    expect(result.bindings.find((b) => b.schema === "direct.v1")?.status).toBe(
      "unregistered",
    );
    expect(result.bindings.find((b) => b.schema === "broken.v1")?.status).toBe(
      "mismatch",
    );
    expect(jsonUtf8ByteLength(result)).toBeLessThan(MAX_MCP_PAYLOAD_BYTES);
    expect(MAX_MCP_PAYLOAD_BYTES).toBeLessThan(MAX_MCP_FRAME_BYTES);
  });

  it("handles L1 client errors, abort signal, note errors, and missing namespace roots", async () => {
    const ac = new AbortController();
    const failingClient: ReadOnlyL1Client = {
      hostStatus: vi
        .fn()
        .mockRejectedValue(
          new HostApiError(
            "host.unavailable",
            "Bearer secret_token_12345 down",
          ),
        ),
      serviceList: vi
        .fn()
        .mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1")),
      serviceInspect: vi
        .fn()
        .mockRejectedValue(new HostApiError("service.notFound", "missing")),
      activityList: vi.fn().mockRejectedValue(new Error("socket hang up")),
      activityInspect: vi.fn().mockResolvedValue({
        activity: {
          activityId: "act-2",
          appCid: "bafyapp1",
          targetId: "/notes/doc2",
          lifecycle: "active",
          processState: "running",
          linkState: "attached",
          operationState: "idle",
          attachmentCount: 1,
          activeRun: {
            runId: "r2",
            status: "running",
            sessionId: "s2",
            exitKind: null,
            exitCode: null,
            exitSignal: null,
            startedAt: "2026-01-01T00:00:00Z",
            endedAt: null,
          },
          createdAt: "2026-01-01T00:00:00Z",
          detachedSince: null,
          lastInteractionAt: "2026-01-01T00:00:01Z",
          updatedAt: "2026-01-01T00:00:01Z",
          targetRef: null,
          targetResolution: null,
          checkpointCid: null,
          savedCid: null,
          retention: null,
        },
        attachments: [],
      }),
      activityLogs: vi
        .fn()
        .mockRejectedValue(new HostApiError("logs.unavailable", "ring gone")),
      activityWait: vi
        .fn()
        .mockRejectedValue(new HostApiError("wait.failed", "wait failed")),
      noteGet: vi
        .fn()
        .mockRejectedValue(new HostApiError("note.notFound", "no note")),
      noteHistory: vi.fn().mockRejectedValue(new Error("history read failed")),
      openEvents: vi
        .fn()
        .mockRejectedValue(new HostApiError("wait.failed", "stream closed")),
    };

    const tracker = new L1EventTracker({ available: true, signal: ac.signal });
    const kernelClient = {
      kernel: {
        inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead2" }),
      },
      content: {
        list: vi.fn().mockRejectedValue(
          new KernelApiError({
            code: "content.notFound",
            message: "not found",
            detail: null,
            httpStatus: 404,
          }),
        ),
      },
    } as unknown as KernelClient;

    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: failingClient,
      l1Events: tracker,
      signal: ac.signal,
    });

    const host = await svc.hostStatus();
    expect(host.available).toBe(false);
    if (!host.available) {
      expect(host.reason).toContain("[REDACTED]");
      expect(host.reason).not.toContain("secret_token_12345");
    }

    expect((await svc.services({ action: "list" })).available).toBe(false);
    expect(
      (await svc.services({ action: "inspect", serviceId: "x" })).available,
    ).toBe(false);
    expect((await svc.activities({ action: "list" })).available).toBe(false);

    const inspected = await svc.activities({
      action: "inspect",
      activityId: "act-2",
    });
    expect(inspected.available).toBe(true);
    if (inspected.action === "inspect" && inspected.available) {
      expect(inspected.activity.note.text).toBeNull();
    }

    expect(
      (await svc.activities({ action: "read_logs", activityId: "act-2" }))
        .available,
    ).toBe(false);
    expect(
      (await svc.activities({ action: "note_history", activityId: "act-2" }))
        .available,
    ).toBe(false);
    expect(
      (await svc.activities({ action: "wait", activityId: "act-2" })).available,
    ).toBe(false);

    const emptyBindings = await svc.appsBindings();
    expect(emptyBindings.apps).toEqual([]);
    expect(emptyBindings.bindings).toEqual([]);
    expect(emptyBindings.fallback.status).toBe("unset");

    // Pre-aborted signal throws abort error
    const aborted = new AbortController();
    aborted.abort();
    await expect(svc.hostStatus(aborted.signal)).rejects.toThrow(/cancelled/i);
    expect(svc.eventsSnapshot().available).toBe(true);
  });

  it("exercises L1EventTracker topic routing, gap, invalidCursor reset, and reconnect", async () => {
    const diagnostics: string[] = [];
    const ac = new AbortController();
    const unavailableTracker = new L1EventTracker({
      available: false,
      signal: ac.signal,
    });
    expect(unavailableTracker.snapshot().mode).toBe("unavailable");
    unavailableTracker.start({ openEvents: vi.fn() });
    await unavailableTracker.waitForExit();

    const tracker = new L1EventTracker({
      available: true,
      signal: ac.signal,
      initialReconnectMs: 5,
      maxReconnectMs: 10,
      onDiagnostic: (msg) => diagnostics.push(msg),
    });

    let callCount = 0;
    const enc = new TextEncoder();
    const openEvents = vi.fn().mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        const chunks = [
          'id: 1\nevent: service.restarted\ndata: {"serviceId":"s1"}\n\n',
          'id: 2\nevent: activity.updated\ndata: {"activityId":"a1"}\n\n',
          'id: 3\nevent: gateway.changed\ndata: {"state":"open"}\n\n',
          'id: 4\nevent: message\ndata: {"topic":"note.updated"}\n\n',
          'id: 5\nevent: message\ndata: {"type":"host.ready"}\n\n',
          "id: 6\nevent: message\ndata: not-json\n\n",
          "id: 7\nevent: custom.unknown\ndata: {}\n\n",
          "id: 8\nevent: events.gap\ndata: {}\n\n",
        ];
        return Promise.resolve({
          bytes: (async function* () {
            await Promise.resolve();
            for (const c of chunks) yield enc.encode(c);
          })(),
          cancel: vi.fn(),
        });
      }
      if (callCount === 2) {
        return Promise.reject(
          new HostApiError("events.invalidCursor", "cursor expired"),
        );
      }
      ac.abort();
      return Promise.reject(new Error("aborted"));
    });

    tracker.start({ openEvents });
    await tracker.waitForExit();

    const snap = tracker.snapshot();
    expect(snap.servicesVersion).toBeGreaterThan(0);
    expect(snap.activitiesVersion).toBeGreaterThan(0);
    expect(snap.gatewayVersion).toBeGreaterThan(0);
    expect(snap.lastCursor).toBeNull();
    expect(diagnostics.some((d) => d.includes("cursor expired"))).toBe(true);
  });

  it("exercises wait termination, maxBytes truncation, and timeout", async () => {
    const ac = new AbortController();

    const stoppedClient = {
      hostStatus: vi.fn(),
      serviceList: vi.fn(),
      serviceInspect: vi.fn(),
      activityList: vi.fn(),
      activityInspect: vi.fn().mockResolvedValue({
        activity: {
          activityId: "act-stop",
          appCid: "bafyapp",
          targetId: "t",
          lifecycle: "stopped",
          processState: "exited",
          linkState: "detached",
          operationState: "idle",
          attachmentCount: 0,
          activeRun: null,
          createdAt: "2026-01-01T00:00:00Z",
          detachedSince: null,
          lastInteractionAt: null,
          updatedAt: "2026-01-01T00:00:00Z",
          targetRef: null,
          targetResolution: null,
          checkpointCid: null,
          savedCid: null,
          retention: null,
        },
        attachments: [],
      }),
      activityLogs: vi.fn(),
      activityWait: vi.fn().mockResolvedValue({
        activityId: "act-stop",
        events: [],
        nextSeq: 0,
        snapshotTail: 0,
        hasMore: false,
        timedOut: false,
        terminated: true,
        reason: "activity stopped",
      }),
      noteGet: vi.fn(),
      noteHistory: vi.fn(),
      openEvents: vi.fn(),
    } as unknown as ReadOnlyL1Client;

    const kernelClient = {
      kernel: { inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead" }) },
      content: { list: vi.fn().mockResolvedValue({ entries: [] }) },
    } as unknown as KernelClient;

    const tracker = new L1EventTracker({ available: true, signal: ac.signal });
    const svc1 = new SystemConsoleL1Service({
      kernelClient,
      l1Client: stoppedClient,
      l1Events: tracker,
      signal: ac.signal,
    });
    const resStop = await svc1.activities({
      action: "wait",
      activityId: "act-stop",
    });
    expect(resStop.available).toBe(true);
    if (resStop.action === "wait" && resStop.available) {
      expect(resStop.terminated).toBe(true);
      expect(resStop.gapDetected).toBe(false);
    }

    // maxBytes truncation via activityWait RPC
    const liveClient = {
      ...stoppedClient,
      activityInspect: vi.fn().mockResolvedValue({
        activity: {
          activityId: "act-live",
          appCid: "bafyapp",
          targetId: "t",
          lifecycle: "active",
          processState: "running",
          linkState: "attached",
          operationState: "idle",
          attachmentCount: 0,
          activeRun: null,
          createdAt: "2026-01-01T00:00:00Z",
          detachedSince: null,
          lastInteractionAt: null,
          updatedAt: "2026-01-01T00:00:00Z",
          targetRef: null,
          targetResolution: null,
          checkpointCid: null,
          savedCid: null,
          retention: null,
        },
        attachments: [],
      }),
      activityWait: vi.fn().mockResolvedValue({
        activityId: "act-live",
        events: [
          {
            seq: 1,
            kind: "activity.tick",
            activityId: "act-live",
            at: "2026-01-01T00:00:01Z",
            submissionId: null,
            reason: "first",
          },
          {
            seq: 2,
            kind: "activity.tick",
            activityId: "act-live",
            at: "2026-01-01T00:00:02Z",
            submissionId: null,
            reason: "x".repeat(120),
          },
        ],
        nextSeq: 2,
        snapshotTail: 2,
        hasMore: false,
        timedOut: false,
        terminated: false,
        reason: null,
      }),
    } as unknown as ReadOnlyL1Client;

    const svc2 = new SystemConsoleL1Service({
      kernelClient,
      l1Client: liveClient,
      l1Events: tracker,
      signal: ac.signal,
    });
    const resTrunc = await svc2.activities({
      action: "wait",
      activityId: "act-live",
      maxBytes: 120,
      afterSeq: 0,
    });
    expect(resTrunc.available).toBe(true);
    if (resTrunc.action === "wait" && resTrunc.available) {
      expect(resTrunc.events.length).toBe(1);
      expect(resTrunc.hasMore).toBe(true);
      expect(resTrunc.nextSeq).toBe(1);
      expect(resTrunc.gapDetected).toBe(false);
    }

    // Timeout path via activityWait RPC
    const hangingClient = {
      ...liveClient,
      activityWait: vi.fn().mockResolvedValue({
        activityId: "act-live",
        events: [],
        nextSeq: 0,
        snapshotTail: 0,
        hasMore: false,
        timedOut: true,
        terminated: false,
        reason: null,
      }),
    } as unknown as ReadOnlyL1Client;

    const svc3 = new SystemConsoleL1Service({
      kernelClient,
      l1Client: hangingClient,
      l1Events: tracker,
      signal: ac.signal,
    });
    const resTimeout = await svc3.activities({
      action: "wait",
      activityId: "act-live",
      timeoutMs: 15,
    });
    expect(resTimeout.available).toBe(true);
    if (resTimeout.action === "wait" && resTimeout.available) {
      expect(resTimeout.timedOut).toBe(true);
    }
  });

  it("covers appsBindings fallback/mismatch/unregistered/empty and hostStatus null subfields", async () => {
    const ac = new AbortController();
    const kernelClient = {
      kernel: { inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead2" }) },
      content: {
        list: vi
          .fn()
          .mockImplementation(
            ({ target }: { target: { root: string; path: string } }) => {
              const path = target.path;
              if (path === "/ipab/apps") {
                return Promise.resolve({
                  entries: [
                    { name: "ok-app", cid: "bafyok", kind: "bundle" },
                    { name: "bad-file", cid: "bafyfile", kind: "file" },
                  ],
                });
              }
              if (path === "/ipab/open/schemas") {
                return Promise.resolve({
                  entries: [
                    { name: "s.matched", cid: "bafyok", kind: "bundle" },
                    { name: "s.unreg", cid: "bafyunreg", kind: "bundle" },
                    { name: "s.file", cid: "bafyfile2", kind: "file" },
                  ],
                });
              }
              if (path === "/ipab/open") {
                return Promise.resolve({
                  entries: [
                    { name: "fallback", cid: "bafyok", kind: "bundle" },
                    { name: "schemas", cid: "bafydir", kind: "directory" },
                  ],
                });
              }
              return Promise.resolve({ entries: [] });
            },
          ),
      },
    } as unknown as KernelClient;

    const l1Client = {
      hostStatus: vi.fn().mockResolvedValue({
        deviceId: "dev-2",
        workbenchRunId: "wb-2",
        stateHash: "hash-2",
        trustUnavailable: true,
        shutdownFence: false,
        kernel: null,
        watchdog: {
          state: "running",
          pid: null,
          restartCount: 0,
          shutdownFence: false,
        },
        gateway: {
          enabled: false,
          state: "disabled",
          listening: false,
          reason: null,
          endpoint: null,
        },
      }),
      serviceList: vi
        .fn()
        .mockRejectedValue(new HostApiError("IPC_DOWN", "pipe closed")),
      serviceInspect: vi
        .fn()
        .mockRejectedValue(new HostApiError("NOT_FOUND", "missing svc")),
      activityList: vi.fn().mockRejectedValue(new Error("generic fail")),
      activityInspect: vi
        .fn()
        .mockRejectedValue(new HostApiError("NOT_FOUND", "missing act")),
      activityLogs: vi.fn().mockRejectedValue(new Error("logs boom")),
      noteGet: vi.fn().mockRejectedValue(new Error("note boom")),
      noteHistory: vi.fn().mockRejectedValue(new Error("history boom")),
      openEvents: vi.fn(),
    } as unknown as ReadOnlyL1Client;

    const tracker = new L1EventTracker({ available: true, signal: ac.signal });
    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client,
      l1Events: tracker,
      signal: ac.signal,
    });

    const ab = await svc.appsBindings({});
    expect(ab.apps.find((a) => a.name === "bad-file")?.status).toBe("mismatch");
    expect(ab.bindings.find((b) => b.schema === "s.matched")?.status).toBe(
      "matched",
    );
    expect(ab.bindings.find((b) => b.schema === "s.unreg")?.status).toBe(
      "unregistered",
    );
    expect(ab.bindings.find((b) => b.schema === "s.file")?.status).toBe(
      "mismatch",
    );
    expect(ab.fallback.present).toBe(true);
    expect(ab.fallback.status).toBe("matched");

    const hs = await svc.hostStatus();
    expect(hs.available).toBe(true);

    expect((await svc.services({ action: "list" })).available).toBe(false);
    expect(
      (await svc.services({ action: "inspect", serviceId: "x" })).available,
    ).toBe(false);
    expect((await svc.activities({ action: "list" })).available).toBe(false);
    expect(
      (await svc.activities({ action: "inspect", activityId: "x" })).available,
    ).toBe(false);
    expect(
      (await svc.activities({ action: "read_logs", activityId: "x" }))
        .available,
    ).toBe(false);
    expect(
      (await svc.activities({ action: "note_history", activityId: "x" }))
        .available,
    ).toBe(false);
  });

  it("covers SSE frame edge cases, 20-event wait cap, 404 NOT_FOUND, and appsBindings fallback mismatch/unregistered", async () => {
    const ac = new AbortController();
    const enc = new TextEncoder();

    // 1. parseSseFrames edge cases via L1EventTracker: \r\n, comments, no-space data:, multiline data, retry:, EOF flush, unknown topic, openEvents throw
    let openCalls = 0;
    const trackerClient = {
      openEvents: vi.fn().mockImplementation(() => {
        openCalls += 1;
        if (openCalls === 1) {
          return Promise.reject(new Error("initial connect failed"));
        }
        if (openCalls === 2) {
          const raw =
            ":keepalive\r\n" +
            "retry: 1000\r\n" +
            "id: 7\r\n" +
            "event: custom.unknown\r\n" +
            "data:line1\r\n" +
            "data: line2\r\n" +
            "\r\n" +
            "id: 8\n" +
            "event: service.updated\n" +
            "data: trailing-without-blank-line";
          return Promise.resolve({
            bytes: (async function* () {
              await Promise.resolve();
              yield enc.encode(raw);
            })(),
            cancel: vi.fn(),
          });
        }
        ac.abort();
        return Promise.reject(new Error("aborted"));
      }),
    } as unknown as ReadOnlyL1Client;

    const diagnostics: string[] = [];
    const tracker = new L1EventTracker({
      available: true,
      signal: ac.signal,
      initialReconnectMs: 5,
      onDiagnostic: (m) => diagnostics.push(m),
    });
    tracker.start(trackerClient);
    await tracker.waitForExit();
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(tracker.snapshot().lastCursor).toBe("8");

    // 2. activities wait: 20-event cap + afterSeq > 0 + 404 NOT_FOUND
    const ac2 = new AbortController();
    const waitClient = {
      activityInspect: vi
        .fn()
        .mockRejectedValueOnce(new HostApiError("NOT_FOUND", "gone", 404)),
      activityWait: vi.fn().mockResolvedValue({
        activityId: "act-20",
        events: Array.from({ length: 22 }, (_, i) => ({
          seq: 6 + i,
          kind: "activity.tick",
          activityId: "act-20",
          at: "2026-01-01T00:00:01Z",
          submissionId: null,
          reason: i === 1 ? null : "x",
        })),
        nextSeq: 27,
        snapshotTail: 27,
        hasMore: false,
        timedOut: false,
        terminated: false,
        reason: null,
      }),
    } as unknown as ReadOnlyL1Client;

    const kernelClient = {
      kernel: { inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead3" }) },
      content: {
        list: vi
          .fn()
          .mockImplementation(
            ({ target }: { target: { root: string; path: string } }) => {
              if (target.path === "/ipab/apps") {
                return Promise.resolve({
                  entries: [
                    { name: "a1", cid: "bafya1", kind: "bundle" },
                    { name: "a2", cid: "bafya2", kind: "bundle" },
                  ],
                });
              }
              if (target.path === "/ipab/open") {
                return Promise.resolve({
                  entries: [
                    { name: "fallback", cid: "bafyfile", kind: "file" },
                    { name: "direct.v1", cid: "bafya1", kind: "bundle" },
                    { name: "direct.v2", cid: "bafyother", kind: "bundle" },
                  ],
                });
              }
              return Promise.resolve({ entries: [] });
            },
          ),
      },
    } as unknown as KernelClient;

    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: waitClient,
      l1Events: new L1EventTracker({ available: true, signal: ac2.signal }),
      signal: ac2.signal,
    });

    const waitRes = await svc.activities({
      action: "wait",
      activityId: "act-20",
      afterSeq: 5,
      timeoutMs: 2_000,
    });
    expect(waitRes.available).toBe(true);
    if (waitRes.action === "wait" && waitRes.available) {
      expect(waitRes.events.length).toBe(20);
      expect(waitRes.hasMore).toBe(true);
    }

    await expect(
      svc.activities({ action: "inspect", activityId: "missing" }),
    ).rejects.toThrow("gone");

    // appsBindings fallback mismatch + direct entries + pagination
    const ab1 = await svc.appsBindings({ appsLimit: 1, bindingsLimit: 1 });
    expect(ab1.fallback.status).toBe("mismatch");
    expect(ab1.appsHasMore).toBe(true);
    expect(ab1.bindingsHasMore).toBe(true);

    // appsBindings fallback unregistered
    (
      kernelClient.content.list as unknown as {
        mockImplementation: (
          fn: (args: { target: { root: string; path: string } }) => Promise<{
            entries: Array<{ name: string; cid: string; kind: string }>;
          }>,
        ) => void;
      }
    ).mockImplementation(
      ({ target }: { target: { root: string; path: string } }) => {
        if (target.path === "/ipab/open") {
          return Promise.resolve({
            entries: [{ name: "fallback", cid: "bafyunreg", kind: "bundle" }],
          });
        }
        return Promise.resolve({ entries: [] });
      },
    );
    const ab2 = await svc.appsBindings({});
    expect(ab2.fallback.status).toBe("unregistered");

    // 4. L1EventTracker topic family coverage (session, note, host, trust, watchdog, events.gap, empty/invalid JSON, type field)
    const ac3 = new AbortController();
    const tracker2 = new L1EventTracker({
      available: true,
      signal: ac3.signal,
      initialReconnectMs: 5,
    });
    const frames = [
      'id: 1\nevent: message\ndata: {"topic":"session.started"}\n\n',
      'id: 2\nevent: message\ndata: {"topic":"note.updated"}\n\n',
      'id: 3\nevent: message\ndata: {"topic":"host.changed"}\n\n',
      'id: 4\nevent: message\ndata: {"topic":"trust.changed"}\n\n',
      'id: 5\nevent: message\ndata: {"topic":"watchdog.restarted"}\n\n',
      'id: 6\nevent: message\ndata: {"type":"gateway.started"}\n\n',
      "id: 7\nevent: message\ndata: not-json\n\n",
      "id: 8\nevent: message\ndata:\n\n",
      "id: 9\nevent: events.gap\ndata: {}\n\n",
    ].join("");
    let called = false;
    tracker2.start({
      openEvents: () => {
        if (called) {
          ac3.abort();
          return Promise.reject(new Error("aborted"));
        }
        called = true;
        return Promise.resolve({
          bytes: (async function* () {
            await Promise.resolve();
            yield new TextEncoder().encode(frames);
          })(),
          cancel: () => {},
        });
      },
    });
    await tracker2.waitForExit();
    const snap2 = tracker2.snapshot();
    expect(snap2.stale).toBe(true);
    expect(snap2.servicesVersion).toBeGreaterThanOrEqual(4);
    expect(snap2.activitiesVersion).toBeGreaterThanOrEqual(5);
    expect(snap2.gatewayVersion).toBeGreaterThanOrEqual(7);

    // 5. Error formatting branches: HostApiError, ErrnoException, plain Error, non-Error
    const errnoErr = Object.assign(new Error("connect failed"), {
      code: "ECONNREFUSED",
    });
    const errL1 = createMockL1Client();
    errL1.mocks.hostStatus
      .mockRejectedValueOnce(new HostApiError("UNAVAILABLE", "down", 503))
      .mockRejectedValueOnce(errnoErr)
      .mockRejectedValueOnce(new Error("plain boom"))
      .mockRejectedValueOnce("string boom");
    const errSvc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: errL1.client,
      l1Events: tracker2,
      signal: new AbortController().signal,
    });
    const g1 = await errSvc.hostStatus();
    expect(g1.available).toBe(false);
    const g2 = await errSvc.hostStatus();
    expect(g2.available).toBe(false);
    const g3 = await errSvc.hostStatus();
    expect(g3.available).toBe(false);
    const g4 = await errSvc.hostStatus();
    expect(g4.available).toBe(false);
  });

  it("exercises createReadOnlyL1Client over a local IPC socket", async () => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname.includes("/events")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end('id: 1\nevent: ping\ndata: {"ok":true}\n\n');
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    const ipcPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\ipab-console-l1-test-${randomUUID()}`
        : path.join(os.tmpdir(), `ipab-console-l1-test-${randomUUID()}.sock`);

    await new Promise<void>((resolve) => server.listen(ipcPath, resolve));
    try {
      const client = createReadOnlyL1Client(ipcPath);
      await expect(client.hostStatus()).resolves.toBeDefined();
      await expect(client.serviceList()).resolves.toBeDefined();
      await expect(client.serviceInspect("s1")).resolves.toBeDefined();
      await expect(client.activityList()).resolves.toBeDefined();
      await expect(client.activityInspect("a1")).resolves.toBeDefined();
      await expect(
        client.activityLogs({ activityId: "a1", offset: "0" }),
      ).resolves.toBeDefined();
      await expect(client.noteGet("a1")).resolves.toBeDefined();
      await expect(client.noteHistory("a1")).resolves.toBeDefined();
      const eventStream = await client.openEvents({
        topics: ["services"],
        sessions: ["s1"],
      });
      eventStream.cancel();
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  });

  it("wires all 4 L1 MCP tools with and without l1Service", async () => {
    const stubService = {} as unknown as SystemConsoleService;
    const readAppAsset = vi.fn().mockResolvedValue(new Uint8Array());

    // Without l1Service -> graceful unavailable fallbacks
    const serverNoL1 = createSystemConsoleMcpServer({
      service: stubService,
      readAppAsset,
    });
    const toolsNoL1 = (
      serverNoL1 as unknown as {
        _registeredTools: Record<
          string,
          {
            handler: (
              args: unknown,
              extra: { signal: AbortSignal },
            ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
          }
        >;
      }
    )._registeredTools;

    const ac = new AbortController();
    const extra = { signal: ac.signal };

    const r1 = await toolsNoL1["l1_host_status"]!.handler({}, extra);
    expect(r1.isError).toBeFalsy();
    expect(r1.structuredContent).toMatchObject({ available: false });

    const r2 = await toolsNoL1["l1_services"]!.handler(
      { action: "list" },
      extra,
    );
    expect(r2.structuredContent).toMatchObject({
      action: "list",
      available: false,
    });

    const r3 = await toolsNoL1["l1_services"]!.handler(
      { action: "inspect", serviceId: "s1" },
      extra,
    );
    expect(r3.structuredContent).toMatchObject({
      action: "inspect",
      available: false,
    });

    const r4 = await toolsNoL1["l1_activities"]!.handler(
      { action: "list" },
      extra,
    );
    expect(r4.structuredContent).toMatchObject({
      action: "list",
      available: false,
    });

    const r5 = await toolsNoL1["l1_activities"]!.handler(
      { action: "inspect", activityId: "a1" },
      extra,
    );
    expect(r5.structuredContent).toMatchObject({
      action: "inspect",
      available: false,
    });

    const r6 = await toolsNoL1["l1_apps_bindings"]!.handler({}, extra);
    expect(r6.isError).toBe(true);

    // With l1Service -> delegates to service methods
    const { client } = createMockL1Client();
    const tracker = new L1EventTracker({ available: true, signal: ac.signal });
    const kernelClient = {
      kernel: { inspect: vi.fn().mockResolvedValue({ headCid: "bafyh" }) },
      content: { list: vi.fn().mockResolvedValue({ entries: [], next: null }) },
    } as unknown as KernelClient;
    const l1Service = new SystemConsoleL1Service({
      kernelClient,
      l1Client: client,
      l1Events: tracker,
      signal: ac.signal,
    });
    const serverWithL1 = createSystemConsoleMcpServer({
      service: stubService,
      l1Service,
      readAppAsset,
    });
    const toolsWithL1 = (
      serverWithL1 as unknown as {
        _registeredTools: Record<
          string,
          {
            handler: (
              args: unknown,
              extra: { signal: AbortSignal },
            ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
          }
        >;
      }
    )._registeredTools;

    expect(
      (await toolsWithL1["l1_host_status"]!.handler({}, extra))
        .structuredContent,
    ).toMatchObject({ available: true });
    expect(
      (await toolsWithL1["l1_services"]!.handler({ action: "list" }, extra))
        .structuredContent,
    ).toMatchObject({ action: "list", available: true });
    expect(
      (await toolsWithL1["l1_activities"]!.handler({ action: "list" }, extra))
        .structuredContent,
    ).toMatchObject({ action: "list", available: true });
    expect(
      (await toolsWithL1["l1_apps_bindings"]!.handler({}, extra))
        .structuredContent,
    ).toMatchObject({ headCid: "bafyh", apps: [], bindings: [] });
  });

  it("covers remaining L1 helper, tracker reconnect, namespace pagination, and activity wait/log branches", async () => {
    // 1. deriveL1EndpointFromKernelEndpoint edge inputs
    expect(deriveL1EndpointFromKernelEndpoint("")).toBeNull();
    expect(deriveL1EndpointFromKernelEndpoint("   ")).toBeNull();
    expect(
      deriveL1EndpointFromKernelEndpoint("http://127.0.0.1:8080"),
    ).toBeNull();
    expect(deriveL1EndpointFromKernelEndpoint("unknown-format")).toBeNull();

    // 2. L1EventTracker unavailable, duplicate start(), clean-close reconnect, invalidCursor reset, non-Error throw, bare SSE field
    const acUnavail = new AbortController();
    const unavailTracker = new L1EventTracker({
      available: false,
      signal: acUnavail.signal,
    });
    const unavailOpen = vi.fn();
    unavailTracker.start({ openEvents: unavailOpen });
    expect(unavailOpen).not.toHaveBeenCalled();
    expect(unavailTracker.snapshot().available).toBe(false);

    const ac = new AbortController();
    const enc = new TextEncoder();
    let calls = 0;
    const reconnectClient: Pick<ReadOnlyL1Client, "openEvents"> = {
      openEvents: vi.fn().mockImplementation(() => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            bytes: (async function* () {
              await Promise.resolve();
              yield enc.encode(
                "barefield\n\nid: 42\nevent: service.updated\ndata: {}\n\n",
              );
            })(),
            cancel: vi.fn(),
          });
        }
        if (calls === 2) {
          return Promise.reject(
            new HostApiError("events.invalidCursor", "cursor expired", 410),
          );
        }
        if (calls === 3) {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          return Promise.reject("non-error-rejection");
        }
        ac.abort();
        return Promise.resolve({
          bytes: (async function* () {
            await Promise.resolve();
            yield enc.encode("id: 1\nevent: ping\ndata: {}\n\n");
          })(),
          cancel: vi.fn(),
        });
      }),
    };
    const diag: string[] = [];
    const tracker = new L1EventTracker({
      available: true,
      signal: ac.signal,
      initialReconnectMs: 5,
      maxReconnectMs: 20,
      onDiagnostic: (m) => diag.push(m),
    });
    tracker.start(reconnectClient);
    tracker.start(reconnectClient); // duplicate start is a no-op
    await tracker.waitForExit();
    expect(diag.some((d) => d.includes("non-error-rejection"))).toBe(true);
    expect(tracker.snapshot().lastCursor).toBeNull();

    // 3. listDirectoryAll multi-page + truncation + appsBindings query filter
    const bigPage = Array.from({ length: 1024 }, (_, idx) => ({
      name: `app-${String(idx)}`,
      cid: `bafy-${String(idx)}`,
      kind: "bundle" as const,
    }));
    const kernelClient = {
      kernel: {
        inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead-big" }),
      },
      content: {
        list: vi
          .fn()
          .mockImplementation(
            ({
              target,
              cursor,
            }: {
              target: { root: string; path: string };
              cursor?: string;
            }) => {
              if (target.path === "/ipab/apps") {
                if (!cursor) {
                  return Promise.resolve({
                    entries: bigPage.slice(0, 600),
                    next: "p2",
                  });
                }
                return Promise.resolve({
                  entries: bigPage.slice(600),
                  next: "p3-truncated",
                });
              }
              return Promise.resolve({ entries: [], next: null });
            },
          ),
      },
    } as unknown as KernelClient;

    // 4. activityLogs empty base64url, serviceInspect null activeGrant + empty runtime.updatedAt, wait 404 + generic error
    const { client, mocks } = createMockL1Client();
    mocks.activityLogs.mockResolvedValueOnce({
      first: "0",
      next: "0",
      end: "0",
      data: "",
    });
    mocks.serviceInspect.mockResolvedValueOnce({
      service: {
        serviceId: "svc-null",
        appCid: "bafyapp",
        enabled: true,
        desired: "stopped",
        configRevision: 1,
        restartPolicy: "never",
        contractVersion: "1.0",
        argvTemplate: [],
        updatedAt: "2026-01-01T00:00:00Z",
      },
      runtime: {
        state: "stopped",
        pid: null,
        startedAt: null,
        updatedAt: "",
        lastError: null,
        restartCount: 0,
        lastExitCode: null,
        lastExitAt: null,
      },
      health: {
        state: "unknown",
        checkedAt: null,
        message: null,
      },
      activeGrant: null,
    });
    mocks.activityWait
      .mockRejectedValueOnce(
        new HostApiError("NOT_FOUND", "gone during wait", 404),
      )
      .mockRejectedValueOnce(new Error("transient wait fail"));

    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: client,
      l1Events: new L1EventTracker({
        available: true,
        signal: new AbortController().signal,
      }),
      signal: new AbortController().signal,
    });

    const ab = await svc.appsBindings({ appsOffset: 0, appsLimit: 5 });
    expect(ab.truncatedScan).toBe(true);
    expect(ab.apps.length).toBe(5);

    const logs = await svc.activities({
      action: "read_logs",
      activityId: "act-1",
    });
    expect(logs.available).toBe(true);
    if (logs.action === "read_logs" && logs.available) {
      expect(logs.text).toBe("");
    }

    const svcDetail = await svc.services({
      action: "inspect",
      serviceId: "svc-null",
    });
    expect(svcDetail.available).toBe(true);
    if (svcDetail.action === "inspect" && svcDetail.available) {
      expect(svcDetail.service.activeGrant).toBeNull();
      expect(svcDetail.service.updatedAt).toBe("2026-01-01T00:00:00Z");
    }

    await expect(
      svc.activities({ action: "wait", activityId: "act-1" }),
    ).rejects.toThrow("gone during wait");

    const waitErr = await svc.activities({
      action: "wait",
      activityId: "act-1",
    });
    expect(waitErr.available).toBe(false);

    // 4. activities wait: maxBytes cap, missing kind/empty reason, timeout abort, caller abort, gap detection
    mocks.activityWait.mockResolvedValueOnce({
      activityId: "act-1",
      events: [
        {
          seq: 1,
          kind: "",
          activityId: "act-1",
          at: "2026-01-01T00:00:01Z",
          submissionId: null,
          reason: "",
        },
        {
          seq: 2,
          kind: "activity.tick",
          activityId: "act-1",
          at: "2026-01-01T00:00:02Z",
          submissionId: null,
          reason: "second-event-exceeding-small-budget-".repeat(4),
        },
      ],
      nextSeq: 2,
      snapshotTail: 2,
      hasMore: false,
      timedOut: false,
      terminated: false,
      reason: null,
    });
    const waitMaxBytes = await svc.activities({
      action: "wait",
      activityId: "act-1",
      maxBytes: 150,
    });
    expect(waitMaxBytes.available).toBe(true);
    if (waitMaxBytes.action === "wait" && waitMaxBytes.available) {
      expect(waitMaxBytes.events.length).toBe(1);
      expect(waitMaxBytes.events[0]?.kind).toBe("event");
      expect(waitMaxBytes.events[0]?.reason).toBeNull();
      expect(waitMaxBytes.hasMore).toBe(true);
      expect(waitMaxBytes.gapDetected).toBe(false);
    }

    mocks.activityWait.mockImplementationOnce(
      (_params, opts) =>
        new Promise<never>((_, reject) => {
          opts?.signal?.addEventListener(
            "abort",
            () => {
              reject(new Error("timeout abort"));
            },
            { once: true },
          );
        }),
    );
    const waitTimeout = await svc.activities({
      action: "wait",
      activityId: "act-1",
      timeoutMs: 10,
    });
    expect(waitTimeout.available).toBe(true);
    if (waitTimeout.action === "wait" && waitTimeout.available) {
      expect(waitTimeout.timedOut).toBe(true);
      expect(waitTimeout.events).toEqual([]);
      expect(waitTimeout.gapDetected).toBe(false);
    }

    const callerAc = new AbortController();
    mocks.activityWait.mockImplementationOnce(
      (_params, opts) =>
        new Promise<never>((_, reject) => {
          callerAc.abort();
          if (opts?.signal?.aborted) {
            reject(new Error("caller aborted"));
            return;
          }
          opts?.signal?.addEventListener(
            "abort",
            () => {
              reject(new Error("caller aborted"));
            },
            { once: true },
          );
        }),
    );
    await expect(
      svc.activities({ action: "wait", activityId: "act-1" }, callerAc.signal),
    ).rejects.toThrow("Operation was cancelled.");

    mocks.activityWait.mockRejectedValueOnce(new Error("rpc mid-call boom"));
    const waitStreamErr = await svc.activities({
      action: "wait",
      activityId: "act-1",
    });
    expect(waitStreamErr.available).toBe(false);
  });

  it("WI99: uses public activityWait RPC with resume, snapshotTail, gap detection (INVALID_CURSOR and seq jump), and terminal stop", async () => {
    const { client, mocks } = createMockL1Client();
    const kernelClient = {
      kernel: { inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead" }) },
      content: { list: vi.fn().mockResolvedValue({ entries: [] }) },
    } as unknown as KernelClient;
    const ac = new AbortController();
    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: client,
      l1Events: new L1EventTracker({ available: true, signal: ac.signal }),
      signal: ac.signal,
    });

    // 1. Resume with afterSeq + snapshotTail passed through to activityWait (never openEvents)
    mocks.openEvents.mockClear();
    mocks.activityWait.mockResolvedValueOnce({
      activityId: "act-1",
      events: [
        {
          seq: 6,
          kind: "activity.note_updated",
          activityId: "act-1",
          at: "2026-01-01T00:00:06Z",
          submissionId: null,
          reason: "Bearer secret_token_12345 updated",
        },
      ],
      nextSeq: 6,
      snapshotTail: 8,
      hasMore: true,
      timedOut: false,
      terminated: false,
      reason: null,
    });
    const res1 = await svc.activities({
      action: "wait",
      activityId: "act-1",
      afterSeq: 5,
      snapshotTail: 8,
      timeoutMs: 1500,
    });
    expect(mocks.openEvents).not.toHaveBeenCalled();
    expect(mocks.activityWait).toHaveBeenCalledWith(
      {
        activityId: "act-1",
        afterSeq: 5,
        snapshotTail: 8,
        timeoutMs: 1500,
        maxBytes: 16384,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );
    expect(res1.available).toBe(true);
    if (res1.action === "wait" && res1.available) {
      expect(res1.nextSeq).toBe(6);
      expect(res1.snapshotTail).toBe(8);
      expect(res1.hasMore).toBe(true);
      expect(res1.gapDetected).toBe(false);
      expect(res1.events[0]?.reason).toBe("Bearer [REDACTED] updated");
    }

    // 2. Seq-jump gap detection: requested afterSeq=5, first event seq=9 -> gapDetected=true
    mocks.activityWait.mockResolvedValueOnce({
      activityId: "act-1",
      events: [
        {
          seq: 9,
          kind: "activity.updated",
          activityId: "act-1",
          at: "2026-01-01T00:00:09Z",
          submissionId: null,
          reason: "jumped",
        },
      ],
      nextSeq: 9,
      snapshotTail: 9,
      hasMore: false,
      timedOut: false,
      terminated: false,
      reason: null,
    });
    const resSeqGap = await svc.activities({
      action: "wait",
      activityId: "act-1",
      afterSeq: 5,
    });
    expect(resSeqGap.available).toBe(true);
    if (resSeqGap.action === "wait" && resSeqGap.available) {
      expect(resSeqGap.gapDetected).toBe(true);
      expect(resSeqGap.nextSeq).toBe(9);
    }

    // 3. INVALID_CURSOR from Host -> gapDetected=true and cursor reset to 0
    mocks.activityWait.mockRejectedValueOnce(
      new HostApiError("INVALID_CURSOR", "cursor behind ring buffer", 400),
    );
    const resCursorGap = await svc.activities({
      action: "wait",
      activityId: "act-1",
      afterSeq: 2,
    });
    expect(resCursorGap.available).toBe(true);
    if (resCursorGap.action === "wait" && resCursorGap.available) {
      expect(resCursorGap.gapDetected).toBe(true);
      expect(resCursorGap.nextSeq).toBe(0);
      expect(resCursorGap.snapshotTail).toBe(0);
      expect(resCursorGap.events).toEqual([]);
      expect(resCursorGap.reason).toContain("cursor behind ring buffer");
    }

    // 4. createReadOnlyL1Client sends POST /v1/activities/wait over local IPC
    const seenRequests: Array<{
      method: string | undefined;
      url: string | undefined;
      body: string;
    }> = [];
    const waitServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        seenRequests.push({
          method: req.method,
          url: req.url,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            activityId: "act-fb",
            events: [],
            nextSeq: 3,
            snapshotTail: 3,
            hasMore: false,
            timedOut: true,
            terminated: false,
            reason: null,
          }),
        );
      });
    });
    const waitIpcPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\ipab-console-l1-wait-${randomUUID()}`
        : path.join(os.tmpdir(), `ipab-console-l1-wait-${randomUUID()}.sock`);
    await new Promise<void>((resolve) =>
      waitServer.listen(waitIpcPath, resolve),
    );
    try {
      const ipcClient = createReadOnlyL1Client(waitIpcPath);
      const rawWait = await ipcClient.activityWait(
        {
          activityId: "act-fb",
          afterSeq: 2,
          snapshotTail: 3,
          timeoutMs: 500,
        },
        { signal: ac.signal },
      );
      expect(seenRequests).toHaveLength(1);
      expect(seenRequests[0]?.method).toBe("POST");
      expect(seenRequests[0]?.url).toBe("/v1/activities/wait");
      expect(JSON.parse(seenRequests[0]?.body ?? "{}")).toEqual({
        activityId: "act-fb",
        afterSeq: 2,
        snapshotTail: 3,
        timeoutMs: 500,
      });
      expect(rawWait.nextSeq).toBe(3);
    } finally {
      await new Promise<void>((resolve) => {
        waitServer.close(() => {
          resolve();
        });
      });
    }
  });

  it("WI102: projects gateway lastSuccessAt and remote member connection status with redaction", async () => {
    const { client, mocks } = createMockL1Client();
    mocks.hostStatus.mockResolvedValueOnce({
      deviceId: "dev-1",
      workbenchRunId: "wb-1",
      stateHash: "hash-abc",
      trustUnavailable: false,
      shutdownFence: false,
      watchdog: {
        state: "running",
        pid: 9999,
        restartCount: 0,
        shutdownFence: false,
      },
      kernel: {
        abiVersion: "1.0.0",
        implementation: { name: "ipab-kernel", version: "0.3.0" },
      },
      gateway: {
        enabled: true,
        state: "running",
        listening: true,
        reason: null,
        endpoint: "https://user:pass@gw.example.com:8443?token=secret",
        lastSuccessAt: "2026-01-01T00:05:00Z",
        members: [
          {
            deviceId: "peer-b",
            authorized: true,
            connected: false,
            activeConnections: 0,
            activeStreams: 0,
            lastSuccessAt: "2026-01-01T00:04:00Z",
          },
          {
            deviceId: "peer-a",
            authorized: true,
            connected: true,
            activeConnections: 2,
            activeStreams: 5,
            lastSuccessAt: "2026-01-01T00:05:00Z",
          },
        ],
      },
    });
    const kernelClient = {
      kernel: { inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead" }) },
      content: { list: vi.fn().mockResolvedValue({ entries: [] }) },
    } as unknown as KernelClient;
    const ac = new AbortController();
    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: client,
      l1Events: new L1EventTracker({ available: true, signal: ac.signal }),
      signal: ac.signal,
    });

    const ov = await svc.hostStatus();
    expect(ov.available).toBe(true);
    if (!ov.available) {
      throw new Error("expected available hostStatus");
    }
    expect(ov.gateway.lastSuccessAt).toBe("2026-01-01T00:05:00Z");
    expect(ov.gateway.membersAvailable).toBe(true);
    expect(ov.gateway.members.map((m) => m.deviceId)).toEqual([
      "peer-a",
      "peer-b",
    ]);
    expect(ov.gateway.members[0]).toEqual({
      deviceId: "peer-a",
      authorized: true,
      connected: true,
      activeConnections: 2,
      activeStreams: 5,
      lastSuccessAt: "2026-01-01T00:05:00Z",
    });
    expect(ov.gateway.endpoint).not.toContain("pass");
    expect(ov.gateway.endpoint).not.toContain("secret");

    // Legacy Host without members array marks membersAvailable=false
    mocks.hostStatus.mockResolvedValueOnce({
      deviceId: "dev-legacy",
      workbenchRunId: "wb-legacy",
      stateHash: "hash-legacy",
      trustUnavailable: false,
      shutdownFence: false,
      watchdog: {
        state: "running",
        pid: 8888,
        restartCount: 0,
        shutdownFence: false,
      },
      kernel: {
        abiVersion: "1.0.0",
        implementation: { name: "ipab-kernel", version: "0.2.0" },
      },
      gateway: {
        enabled: true,
        state: "running",
        listening: true,
        reason: null,
        endpoint: "http://127.0.0.1:8080",
      },
    });
    const ovLegacy = await svc.hostStatus();
    expect(ovLegacy.available).toBe(true);
    if (!ovLegacy.available) {
      throw new Error("expected available legacy hostStatus");
    }
    expect(ovLegacy.gateway.membersAvailable).toBe(false);
    expect(ovLegacy.gateway.members).toEqual([]);
    expect(ovLegacy.gateway.lastSuccessAt).toBeNull();
  });

  it("WI106: defers terminated, timedOut, and reason when locally truncating 21 small events ending in terminal, then resumes through seq 21", async () => {
    const { client, mocks } = createMockL1Client();
    const all21Events = Array.from({ length: 21 }, (_, idx) => ({
      seq: idx + 1,
      kind: idx === 20 ? "activity.terminated" : "activity.updated",
      activityId: "act-21",
      at: `2026-01-01T00:00:${String(idx + 1).padStart(2, "0")}Z`,
      submissionId: null,
      reason: idx === 20 ? "terminal event" : `ev-${idx + 1}`,
    }));

    // Page 1: Host returns 21 small events ending in a terminal event
    mocks.activityWait.mockResolvedValueOnce({
      activityId: "act-21",
      events: all21Events,
      nextSeq: 21,
      snapshotTail: 21,
      hasMore: false,
      timedOut: true,
      terminated: true,
      reason: "activity stopped",
    });

    // Page 2: Resume from afterSeq=20, snapshotTail=21 returns seq 21 and terminal status
    mocks.activityWait.mockResolvedValueOnce({
      activityId: "act-21",
      events: [all21Events[20]!],
      nextSeq: 21,
      snapshotTail: 21,
      hasMore: false,
      timedOut: false,
      terminated: true,
      reason: "activity stopped",
    });

    const kernelClient = {
      kernel: { inspect: vi.fn().mockResolvedValue({ headCid: "bafyhead" }) },
      content: { list: vi.fn().mockResolvedValue({ entries: [] }) },
    } as unknown as KernelClient;
    const ac = new AbortController();
    const svc = new SystemConsoleL1Service({
      kernelClient,
      l1Client: client,
      l1Events: new L1EventTracker({ available: true, signal: ac.signal }),
      signal: ac.signal,
    });

    const page1 = await svc.activities({
      action: "wait",
      activityId: "act-21",
      afterSeq: 0,
    });
    expect(page1.available).toBe(true);
    if (!page1.available || page1.action !== "wait") {
      throw new Error("expected available wait response");
    }
    expect(page1.events).toHaveLength(20);
    expect(page1.events[0]?.seq).toBe(1);
    expect(page1.events[19]?.seq).toBe(20);
    expect(page1.nextSeq).toBe(20);
    expect(page1.snapshotTail).toBe(21);
    expect(page1.hasMore).toBe(true);
    expect(page1.terminated).toBe(false);
    expect(page1.timedOut).toBe(false);
    expect(page1.reason).toBeNull();

    const page2 = await svc.activities({
      action: "wait",
      activityId: "act-21",
      afterSeq: page1.nextSeq,
      snapshotTail: page1.snapshotTail,
    });
    expect(mocks.activityWait).toHaveBeenNthCalledWith(
      2,
      {
        activityId: "act-21",
        afterSeq: 20,
        snapshotTail: 21,
        timeoutMs: 2500,
        maxBytes: 16384,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) as unknown }),
    );
    expect(page2.available).toBe(true);
    if (!page2.available || page2.action !== "wait") {
      throw new Error("expected available wait response");
    }
    expect(page2.events).toHaveLength(1);
    expect(page2.events[0]?.seq).toBe(21);
    expect(page2.events[0]?.kind).toBe("activity.terminated");
    expect(page2.nextSeq).toBe(21);
    expect(page2.snapshotTail).toBe(21);
    expect(page2.hasMore).toBe(false);
    expect(page2.terminated).toBe(true);
    expect(page2.reason).toBe("activity stopped");
  });
});
