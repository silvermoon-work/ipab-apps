import {
  KernelApiError,
  KernelProtocolError,
  type KernelClient,
  type KernelSseEvent,
} from "@ipab/kernel-client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  createLocalAppAssetReader,
  createSystemConsoleKernelApp,
  createSystemConsoleMcpServer,
  parseConsoleArgv,
  readUiAssetChunk,
  resolveFallbackAppCid,
} from "../src/server/app.js";
import {
  classifyKernelError,
  combineAbortSignals,
  ConsoleEventTracker,
  SystemConsoleService,
} from "../src/server/host.js";
import {
  buildAvailabilityItems,
  CONSOLE_VIEW_URI,
  ConsoleToolError,
  decodeDecisionJws,
  decodeRosterJws,
  joinContentPath,
  normalizeContentPath,
} from "../src/shared/model.js";

function makeCompactJws(header: object, payload: object): string {
  const h = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const p = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${h}.${p}.sig`;
}

function createFakeKernelClient(
  overrides: Partial<KernelClient> = {},
): KernelClient {
  const base = {
    kernel: {
      ping: vi.fn().mockResolvedValue({ ok: true }),
      inspect: vi.fn().mockResolvedValue({
        abiVersion: "1.0.0",
        implementation: { name: "ipab-kernel", version: "0.3.0" },
        deviceId: "dev-local",
        headCid: "bafyhead1",
        cursor: "cur-1",
      }),
    },
    content: {
      list: vi.fn().mockResolvedValue({
        rootCid: "bafyhead1",
        cid: "bafydir1",
        entries: [{ name: "hello.txt", kind: "file", cid: "bafyfile1" }],
        next: null,
      }),
      inspect: vi.fn().mockResolvedValue({
        rootCid: "bafyhead1",
        cid: "bafyfile1",
        node: { kind: "file", size: "5" },
      }),
      probe: vi.fn().mockResolvedValue({
        states: ["present", "missing"],
        protectedUntil: "2026-01-01T00:00:00Z",
      }),
    },
    downloadFile: vi.fn().mockResolvedValue({
      status: 206,
      rootCid: "bafyhead1",
      nodeCid: "bafyfile1",
      contentLength: 5,
      contentRange: "bytes 0-4/5",
      stream: Readable.from([Buffer.from("hello")]),
    }),
    session: {
      list: vi.fn().mockResolvedValue({
        processes: [
          {
            sessionId: "sess-1",
            appCid: "bafyapp1",
            state: { kind: "running" },
            startedAt: "2026-01-01T00:00:00Z",
          },
        ],
        cursor: "cur-2",
      }),
      inspect: vi.fn().mockResolvedValue({
        process: {
          sessionId: "sess-1",
          appCid: "bafyapp1",
          state: { kind: "running" },
          startedAt: "2026-01-01T00:00:00Z",
        },
        cursor: "cur-2",
      }),
      readLogs: vi.fn().mockResolvedValue({
        first: "10",
        next: "15",
        end: "20",
        data: Buffer.from("hello", "utf8").toString("base64url"),
        cursor: "cur-2",
      }),
      stop: vi.fn().mockResolvedValue({
        process: {
          sessionId: "sess-1",
          appCid: "bafyapp1",
          state: { kind: "stopping" },
          startedAt: "2026-01-01T00:00:00Z",
        },
        cursor: "cur-3",
      }),
      kill: vi.fn().mockResolvedValue({
        process: {
          sessionId: "sess-1",
          appCid: "bafyapp1",
          state: { kind: "exited", code: null, signal: "SIGKILL" },
          startedAt: "2026-01-01T00:00:00Z",
        },
        cursor: "cur-4",
      }),
    },
    trust: {
      inspect: vi.fn().mockResolvedValue({
        root: "root-key",
        generation: "1",
        epoch: "2",
        roster: makeCompactJws(
          { alg: "EdDSA", kid: "root-key", typ: "ipab-roster-v1+jws" },
          {
            root: "root-key",
            generation: "1",
            epoch: "2",
            members: [
              {
                deviceId: "dev-local",
                key: { kty: "OKP", crv: "Ed25519", x: "abc" },
              },
            ],
          },
        ),
      }),
      list: vi.fn().mockResolvedValue({
        epoch: "2",
        revision: "3",
        records: [
          makeCompactJws(
            { alg: "EdDSA", kid: "root-key", typ: "ipab-decision-v1+jws" },
            {
              root: "root-key",
              epoch: "2",
              appCid: "bafyapp1",
              deviceId: "dev-local",
              action: "approve",
              counter: "1",
              barrier: "b1",
            },
          ),
        ],
        next: null,
      }),
      evaluate: vi.fn().mockResolvedValue({
        kind: "trusted",
        barrier: "b1",
      }),
    },
    subscribeEvents: vi.fn().mockImplementation(async function* (opts?: {
      signal?: AbortSignal;
    }) {
      await new Promise<void>((resolve) => {
        if (opts?.signal?.aborted) {
          resolve();
          return;
        }
        opts?.signal?.addEventListener(
          "abort",
          () => {
            resolve();
          },
          {
            once: true,
          },
        );
      });
      yield* [];
    }),
  };
  return { ...base, ...overrides } as unknown as KernelClient;
}

describe("model helpers", { tags: ["unit"] }, () => {
  it("normalizes safe content paths and rejects unsafe paths", () => {
    expect(normalizeContentPath(undefined)).toBe("/");
    expect(normalizeContentPath("")).toBe("/");
    expect(normalizeContentPath("/")).toBe("/");
    expect(normalizeContentPath("a/b/")).toBe("/a/b");
    expect(joinContentPath("/", "foo")).toBe("/foo");
    expect(joinContentPath("/a", "b")).toBe("/a/b");

    expect(() => normalizeContentPath("/a/../b")).toThrow(ConsoleToolError);
    expect(() => normalizeContentPath("a\\b")).toThrow(ConsoleToolError);
    expect(() => normalizeContentPath("/a/%2e%2e/b")).toThrow(ConsoleToolError);
    expect(() => normalizeContentPath("/a\x00b")).toThrow(ConsoleToolError);
    expect(() => joinContentPath("/", "../x")).toThrow(ConsoleToolError);
  });

  it("decodes roster and decision JWS records and handles malformed inputs", () => {
    expect(decodeRosterJws(null, "dev-1").status).toBe("not_installed");

    const badTyp = makeCompactJws(
      { alg: "EdDSA", kid: "k", typ: "ipab-decision-v1+jws" },
      {},
    );
    expect(decodeRosterJws(badTyp, "dev-1").status).toBe("parse_error");
    expect(decodeRosterJws("not-a-jws", "dev-1").status).toBe("parse_error");

    const wrongDecisionTyp = makeCompactJws(
      { alg: "EdDSA", kid: "k", typ: "ipab-roster-v1+jws" },
      {},
    );
    expect(decodeDecisionJws(wrongDecisionTyp).status).toBe("parse_error");
    expect(decodeDecisionJws("bad.jws").status).toBe("parse_error");

    expect(() =>
      buildAvailabilityItems(["cid1", "cid2"], {
        states: ["complete"],
        protectedUntil: "2026-01-01T00:00:00Z",
      }),
    ).toThrow(ConsoleToolError);
  });
});

describe("error classification and event tracker", { tags: ["unit"] }, () => {
  it("classifies kernel API, protocol, abort, and unknown errors", () => {
    const controller = new AbortController();
    controller.abort();
    expect(classifyKernelError(new Error("x"), controller.signal).code).toBe(
      "CANCELLED",
    );
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 404,
          code: "content.notFound",
          message: "missing",
          detail: null,
        }),
      ).code,
    ).toBe("NOT_FOUND");
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 403,
          code: "trust.untrusted",
          message: "denied",
          detail: null,
        }),
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 413,
          code: "protocol.tooLarge",
          message: "big",
          detail: null,
        }),
      ).code,
    ).toBe("LIMIT_EXCEEDED");
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 400,
          code: "protocol.invalidRequest",
          message: "bad",
          detail: null,
        }),
      ).code,
    ).toBe("INVALID_ARGUMENT");
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 500,
          code: "kernel.busy",
          message: "busy",
          detail: null,
        }),
      ).code,
    ).toBe("KERNEL_UNAVAILABLE");
    expect(classifyKernelError(new KernelProtocolError("bad json")).code).toBe(
      "KERNEL_UNAVAILABLE",
    );
    expect(combineAbortSignals(undefined, undefined)).toBeUndefined();
    expect(combineAbortSignals(controller.signal)).toBe(controller.signal);
    expect(
      combineAbortSignals(controller.signal, new AbortController().signal)
        ?.aborted,
    ).toBe(true);
  });

  it("tracks SSE events, marks stale on error, resets invalid cursor, and stops cleanly", async () => {
    let attempt = 0;
    const client = createFakeKernelClient({
      subscribeEvents: vi.fn().mockImplementation(async function* (opts?: {
        signal?: AbortSignal;
      }): AsyncGenerator<KernelSseEvent> {
        attempt += 1;
        if (attempt === 1) {
          yield {
            id: "c1",
            event: "content.headChanged",
            data: { headCid: "bafy2" },
          } as KernelSseEvent;
          yield {
            id: "c2",
            event: "session.stateChanged",
            data: {},
          } as KernelSseEvent;
          yield {
            id: "c3",
            event: "trust.changed",
            data: {},
          } as KernelSseEvent;
          throw new KernelApiError({
            httpStatus: 409,
            code: "events.invalidCursor",
            message: "bad cursor",
            detail: null,
          });
        }
        await new Promise<void>((resolve) => {
          opts?.signal?.addEventListener(
            "abort",
            () => {
              resolve();
            },
            {
              once: true,
            },
          );
        });
      }),
    });

    const controller = new AbortController();
    const diagnostics: string[] = [];
    const tracker = new ConsoleEventTracker({
      client,
      signal: controller.signal,
      initialReconnectMs: 5,
      maxReconnectMs: 10,
      onDiagnostic: (msg) => diagnostics.push(msg),
    });

    await vi.waitFor(() => {
      expect(tracker.snapshot().version).toBe(3);
      expect(tracker.snapshot().stale).toBe(true);
    });
    expect(tracker.snapshot().contentVersion).toBe(1);
    expect(tracker.snapshot().sessionsVersion).toBe(1);
    expect(tracker.snapshot().trustVersion).toBe(1);
    expect(diagnostics.length).toBeGreaterThan(0);

    await tracker.stop();
    expect(tracker.snapshot().connected).toBe(false);
  });
});

describe("SystemConsoleService and MCP server", { tags: ["unit"] }, () => {
  it("handles argv parsing and UI chunk reads", async () => {
    const validCid =
      "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
    expect(parseConsoleArgv(["--app-cid", validCid])).toBe(validCid);
    expect(
      parseConsoleArgv([
        "--app-cid",
        validCid,
        "--ipab-run-id=11111111-1111-4111-8111-111111111111",
        "--ipab-activity-id=22222222-2222-4222-8222-222222222222",
      ]),
    ).toBe(validCid);
    expect(
      parseConsoleArgv(
        ["--ipab-run-id=run-1", "--ipab-owner-id=owner-1", "--ipab-flag"],
        validCid,
      ),
    ).toBe(validCid);
    expect(() =>
      parseConsoleArgv([
        "--app-cid",
        validCid,
        "--ipab-run-id=run-1",
        "--unknown-flag",
      ]),
    ).toThrow(ConsoleToolError);
    expect(() => parseConsoleArgv(["--app-cid", validCid, "--ipab-"])).toThrow(
      ConsoleToolError,
    );
    expect(() => parseConsoleArgv(["--app-cid", validCid, "extra"])).toThrow(
      ConsoleToolError,
    );
    expect(parseConsoleArgv(["--ipab-run-id=run-1"])).toBeNull();
    expect(parseConsoleArgv([])).toBeNull();

    const reader = vi.fn().mockImplementation((p: string) => {
      if (p.endsWith("ui-manifest.json")) {
        return Promise.resolve(
          JSON.stringify({ chunked: true, count: 1, totalBytes: 4 }),
        );
      }
      return Promise.resolve("YWJjZA==");
    });
    const chunk = await readUiAssetChunk(0, reader);
    expect(chunk).toEqual({
      part: 0,
      count: 1,
      totalBytes: 4,
      dataBase64: "YWJjZA==",
    });
    await expect(readUiAssetChunk(1, reader)).rejects.toThrow(ConsoleToolError);
  });

  it("resolves fallback appCid from env or kernel session list and reads local assets", async () => {
    const validCid =
      "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
    const otherCid =
      "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

    // 1. Valid IPAB_APP_CID env takes precedence without calling session.list
    const listSpy = vi.fn();
    const envClient = createFakeKernelClient({
      session: {
        list: listSpy,
      } as unknown as KernelClient["session"],
    });
    expect(
      await resolveFallbackAppCid({
        client: envClient,
        argv: [],
        env: { IPAB_APP_CID: validCid },
      }),
    ).toBe(validCid);
    expect(listSpy).not.toHaveBeenCalled();

    // 2. Malformed IPAB_APP_CID falls through to --ipab-run-id match in session.list
    const runClient = createFakeKernelClient({
      session: {
        list: vi.fn().mockResolvedValue({
          processes: [
            {
              sessionId: "s-other",
              appCid: otherCid,
              argv: ["--ipab-run-id=run-other"],
              state: { kind: "running" },
            },
            {
              sessionId: "s-self",
              appCid: validCid,
              argv: ["--ipab-run-id=run-self", "--ipab-activity-id=act-self"],
              state: { kind: "running" },
            },
          ],
        }),
      } as unknown as KernelClient["session"],
    });
    expect(
      await resolveFallbackAppCid({
        client: runClient,
        argv: ["--ipab-run-id=run-self", "--ipab-activity-id=act-self"],
        env: { IPAB_APP_CID: "not-a-valid-cid" },
      }),
    ).toBe(validCid);

    // 3. Matches --ipab-activity-id when --ipab-run-id is absent
    expect(
      await resolveFallbackAppCid({
        client: runClient,
        argv: ["--ipab-activity-id=act-self"],
        env: {},
      }),
    ).toBe(validCid);

    // 4. Exact argv match when unique, and null when ambiguous
    const bareClient = createFakeKernelClient({
      session: {
        list: vi.fn().mockResolvedValue({
          processes: [
            {
              sessionId: "s-bare",
              appCid: validCid,
              argv: [],
              state: { kind: "running" },
            },
          ],
        }),
      } as unknown as KernelClient["session"],
    });
    expect(
      await resolveFallbackAppCid({
        client: bareClient,
        argv: [],
        env: {},
      }),
    ).toBe(validCid);

    const ambiguousClient = createFakeKernelClient({
      session: {
        list: vi.fn().mockResolvedValue({
          processes: [
            {
              sessionId: "s-1",
              appCid: validCid,
              argv: [],
              state: { kind: "running" },
            },
            {
              sessionId: "s-2",
              appCid: otherCid,
              argv: [],
              state: { kind: "running" },
            },
          ],
        }),
      } as unknown as KernelClient["session"],
    });
    expect(
      await resolveFallbackAppCid({
        client: ambiguousClient,
        argv: [],
        env: {},
      }),
    ).toBeNull();

    // 5. Kernel session.list failure, malformed process CID, exited-only fallback, and signal forwarding
    const failingClient = createFakeKernelClient({
      session: {
        list: vi.fn().mockRejectedValue(new Error("kernel offline")),
      } as unknown as KernelClient["session"],
    });
    const fallbackCtrl = new AbortController();
    expect(
      await resolveFallbackAppCid({
        client: failingClient,
        argv: [],
        env: {},
        signal: fallbackCtrl.signal,
      }),
    ).toBeNull();

    const malformedProcClient = createFakeKernelClient({
      session: {
        list: vi.fn().mockResolvedValue({
          cursor: "c1",
          processes: [
            {
              sessionId: "s-bad",
              appCid: "not-a-valid-cid",
              argv: ["--ipab-run-id=run-miss", "--ipab-activity-id=act-bad"],
              state: { kind: "exited", exit: { kind: "code", code: 0 } },
            },
          ],
        }),
      } as unknown as KernelClient["session"],
    });
    expect(
      await resolveFallbackAppCid({
        client: malformedProcClient,
        argv: ["--ipab-run-id=run-miss", "--ipab-activity-id=act-bad"],
        env: {},
      }),
    ).toBeNull();

    // 6. Local app asset reader reads files inside bundle root, forwards abort signals, and rejects traversal
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "sysconsole-assets-"));
    try {
      await mkdir(path.join(tmpDir, "resources", "mcp"), { recursive: true });
      await writeFile(
        path.join(tmpDir, "resources", "mcp", "console.html"),
        "<html>local</html>",
        "utf8",
      );
      const localReader = createLocalAppAssetReader(tmpDir);
      const bytes = await localReader("resources/mcp/console.html");
      expect(Buffer.from(bytes).toString("utf8")).toBe("<html>local</html>");
      await expect(localReader("../escape.txt")).rejects.toThrow();

      const localCtrl = new AbortController();
      const readerWithSignal = createLocalAppAssetReader(
        tmpDir,
        localCtrl.signal,
      );
      const bytesWithSignal = await readerWithSignal(
        "resources/mcp/console.html",
        { signal: new AbortController().signal },
      );
      expect(Buffer.from(bytesWithSignal).toString("utf8")).toBe(
        "<html>local</html>",
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("exposes all console tools over MCP and enforces stop/kill safety", async () => {
    const fakeClient = createFakeKernelClient();
    const controller = new AbortController();
    const tracker = new ConsoleEventTracker({
      client: fakeClient,
      signal: controller.signal,
    });
    const service = new SystemConsoleService({
      client: fakeClient,
      signal: controller.signal,
      appCid: "bafyapp1",
      events: tracker,
    });

    const server = createSystemConsoleMcpServer({
      service,
      readAppAsset: (assetPath) => {
        if (assetPath.endsWith("console.html")) {
          return Promise.resolve(
            Buffer.from("<html><body>ok</body></html>", "utf8"),
          );
        }
        if (assetPath.endsWith("ui-manifest.json")) {
          return Promise.resolve(
            Buffer.from(
              JSON.stringify({ chunked: true, count: 1, totalBytes: 2 }),
              "utf8",
            ),
          );
        }
        return Promise.resolve(Buffer.from("b2s=", "utf8"));
      },
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "test", version: "0.0.0" });
    await Promise.all([
      server.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    const tools = await mcpClient.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "kernel_overview",
        "console_events",
        "content_browse",
        "session_query",
        "session_stop",
        "session_kill",
        "trust_overview",
        "ui_asset_chunk",
      ]),
    );

    const viewRes = await mcpClient.readResource({ uri: CONSOLE_VIEW_URI });
    expect(viewRes.contents[0]).toMatchObject({
      uri: CONSOLE_VIEW_URI,
      text: "<html><body>ok</body></html>",
    });

    const overview = await mcpClient.callTool({
      name: "kernel_overview",
      arguments: {},
    });
    expect(overview.isError).toBeFalsy();
    expect(overview.structuredContent).toMatchObject({
      reachable: true,
      appCid: "bafyapp1",
    });

    const listRes = await mcpClient.callTool({
      name: "content_browse",
      arguments: { action: "list", path: "/" },
    });
    expect(listRes.structuredContent).toMatchObject({
      action: "list",
      root: "bafyhead1",
    });

    const inspectRes = await mcpClient.callTool({
      name: "content_browse",
      arguments: { action: "inspect", path: "/hello.txt" },
    });
    expect(inspectRes.structuredContent).toMatchObject({
      action: "inspect",
      cid: "bafyfile1",
    });

    const previewRes = await mcpClient.callTool({
      name: "content_browse",
      arguments: { action: "preview", path: "/hello.txt" },
    });
    expect(previewRes.structuredContent).toMatchObject({
      action: "preview",
      preview: { kind: "text", text: "hello", truncated: false },
    });

    const probeRes = await mcpClient.callTool({
      name: "content_browse",
      arguments: { action: "probe", cids: ["bafy1", "bafy2"] },
    });
    expect(probeRes.structuredContent).toMatchObject({
      action: "probe",
      items: [
        { cid: "bafy1", state: "present" },
        { cid: "bafy2", state: "missing" },
      ],
    });

    const logsRes = await mcpClient.callTool({
      name: "session_query",
      arguments: { action: "read_logs", sessionId: "sess-1", offset: "0" },
    });
    expect(logsRes.structuredContent).toMatchObject({
      action: "read_logs",
      gapDetected: true,
      hasMore: true,
      text: "hello",
    });

    const badStop = await mcpClient.callTool({
      name: "session_stop",
      arguments: { sessionId: "sess-1", confirmSessionId: "sess-other" },
    });
    expect(badStop.isError).toBe(true);

    const okStop = await mcpClient.callTool({
      name: "session_stop",
      arguments: { sessionId: "sess-1", confirmSessionId: "sess-1" },
    });
    expect(okStop.isError).toBeFalsy();
    expect(fakeClient.session.kill).not.toHaveBeenCalled();

    const okKill = await mcpClient.callTool({
      name: "session_kill",
      arguments: {
        sessionId: "sess-1",
        confirmSessionId: "sess-1",
        confirmKill: true,
      },
    });
    expect(okKill.isError).toBeFalsy();

    // Exited session must be rejected as STALE_TARGET
    vi.mocked(fakeClient.session.inspect).mockResolvedValueOnce({
      process: {
        sessionId: "sess-1",
        appCid: "bafyapp1",
        argv: [],
        state: {
          kind: "exited",
          endedAt: "2026-01-01T00:01:00Z",
          exit: { kind: "code", code: 0 },
        },
        startedAt: "2026-01-01T00:00:00Z",
      },
      cursor: "cur-5",
    });
    const staleStop = await mcpClient.callTool({
      name: "session_stop",
      arguments: { sessionId: "sess-1", confirmSessionId: "sess-1" },
    });
    expect(staleStop.isError).toBe(true);
    expect(staleStop.structuredContent).toMatchObject({ code: "STALE_TARGET" });

    const trustInspect = await mcpClient.callTool({
      name: "trust_overview",
      arguments: { action: "inspect" },
    });
    expect(trustInspect.structuredContent).toMatchObject({
      action: "inspect",
      localDeviceId: "dev-local",
      roster: { status: "parsed" },
    });

    const trustList = await mcpClient.callTool({
      name: "trust_overview",
      arguments: { action: "list_decisions", appCid: "bafyapp1" },
    });
    expect(trustList.structuredContent).toMatchObject({
      action: "list_decisions",
      epoch: "2",
    });

    const trustEval = await mcpClient.callTool({
      name: "trust_overview",
      arguments: {
        action: "evaluate",
        appCid: "bafyapp1",
        deviceId: "dev-local",
      },
    });
    expect(trustEval.structuredContent).toMatchObject({
      action: "evaluate",
      verdict: { kind: "trusted" },
    });

    const chunkRes = await mcpClient.callTool({
      name: "ui_asset_chunk",
      arguments: { part: 0 },
    });
    expect(chunkRes.structuredContent).toMatchObject({
      part: 0,
      count: 1,
      dataBase64: "b2s=",
    });

    await mcpClient.close();
    await server.close();
    await tracker.stop();
  });

  it("produces binary summary when preview contains NUL bytes", async () => {
    const fakeClient = createFakeKernelClient({
      downloadFile: vi.fn().mockResolvedValue({
        status: 206,
        rootCid: "bafyhead1",
        nodeCid: "bafybin1",
        contentLength: 4,
        contentRange: "bytes 0-3/100",
        stream: Readable.from([Buffer.from([0x00, 0xde, 0xad, 0xbe, 0xef])]),
      }),
    });
    const controller = new AbortController();
    const tracker = new ConsoleEventTracker({
      client: fakeClient,
      signal: controller.signal,
    });
    const service = new SystemConsoleService({
      client: fakeClient,
      signal: controller.signal,
      appCid: "bafyapp1",
      events: tracker,
    });

    const res = await service.contentBrowse({
      action: "preview",
      path: "/bin.dat",
      maxBytes: 4,
    });
    expect(res).toMatchObject({
      action: "preview",
      preview: {
        kind: "binary",
        hexPreview: "00 de ad be",
        bytesRead: 4,
        totalSize: 100,
        truncated: true,
      },
    });
    await tracker.stop();
  });

  it("classifies kernel errors, handles missing readAppAsset, and creates kernel app", async () => {
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 400,
          code: "protocol.invalidRequest",
          message: "bad input",
          detail: null,
        }),
      ).code,
    ).toBe("INVALID_ARGUMENT");
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 403,
          code: "trust.untrusted",
          message: "forbidden",
          detail: null,
        }),
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 413,
          code: "protocol.tooLarge",
          message: "too large",
          detail: null,
        }),
      ).code,
    ).toBe("LIMIT_EXCEEDED");
    expect(
      classifyKernelError(
        new KernelApiError({
          httpStatus: 503,
          code: "kernel.busy",
          message: "unavailable",
          detail: null,
        }),
      ).code,
    ).toBe("KERNEL_UNAVAILABLE");
    expect(classifyKernelError(new Error("boom")).code).toBe(
      "KERNEL_UNAVAILABLE",
    );

    const aborted = new AbortController();
    aborted.abort();
    expect(classifyKernelError(new Error("aborted"), aborted.signal).code).toBe(
      "CANCELLED",
    );

    const notChunked = vi
      .fn()
      .mockResolvedValue(
        JSON.stringify({ chunked: false, count: 0, totalBytes: 0 }),
      );
    await expect(readUiAssetChunk(0, notChunked)).rejects.toThrow(
      ConsoleToolError,
    );

    // Server without readAppAsset returns error for ui_asset_chunk
    const fakeClient = createFakeKernelClient();
    const controller = new AbortController();
    const tracker = new ConsoleEventTracker({
      client: fakeClient,
      signal: controller.signal,
    });
    const service = new SystemConsoleService({
      client: fakeClient,
      signal: controller.signal,
      appCid: "bafyapp1",
      events: tracker,
    });
    const server = createSystemConsoleMcpServer({ service });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const mcpClient = new Client(
      { name: "test-no-asset", version: "0.0.0" },
      { capabilities: {} },
    );
    await Promise.all([
      server.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);
    const chunkErr = await mcpClient.callTool({
      name: "ui_asset_chunk",
      arguments: { part: 0 },
    });
    expect(chunkErr.isError).toBe(true);
    await mcpClient.close();
    await server.close();
    await tracker.stop();

    // Kernel app factory returns a valid KernelApp
    const kernelApp = createSystemConsoleKernelApp();
    expect(kernelApp).toBeDefined();
  });

  it("handles kernelOverview unreachable, service error paths, invalid UTF-8 preview, and tracker reconnect", async () => {
    // Tracker reconnect after stream close + invalidCursor + unknown event
    let attempt = 0;
    const reconnectClient = createFakeKernelClient({
      subscribeEvents: vi.fn().mockImplementation(async function* (opts?: {
        readonly signal?: AbortSignal;
      }) {
        attempt += 1;
        if (attempt === 1) {
          yield { id: "c-1", event: "unknown.topic", data: "{}" };
          return; // clean close triggers reconnect
        }
        if (attempt === 2) {
          throw new KernelApiError({
            httpStatus: 400,
            code: "events.invalidCursor",
            message: "bad cursor",
            detail: null,
          });
        }
        yield { id: "c-2", event: "content.headChanged", data: "{}" };
        await new Promise<void>((resolve) => {
          if (opts?.signal?.aborted) {
            resolve();
            return;
          }
          opts?.signal?.addEventListener(
            "abort",
            () => {
              resolve();
            },
            {
              once: true,
            },
          );
        });
      }),
    });
    const tCtrl = new AbortController();
    const tracker = new ConsoleEventTracker({
      client: reconnectClient,
      signal: tCtrl.signal,
      initialReconnectMs: 1,
      maxReconnectMs: 2,
    });
    await vi.waitFor(() => {
      expect(tracker.snapshot().lastCursor).toBe("c-2");
    });
    expect(tracker.snapshot().contentVersion).toBeGreaterThanOrEqual(2);
    await tracker.stop();

    // Service error paths + invalid UTF-8 binary preview + sessionKill guards
    const failingClient = createFakeKernelClient({
      downloadFile: vi.fn().mockResolvedValue({
        status: 200,
        rootCid: "bafyhead1",
        nodeCid: "bafybadutf8",
        contentLength: 3,
        contentRange: null,
        stream: Readable.from([Buffer.from([0xff, 0xfe, 0xfd])]),
      }),
    });
    vi.mocked(failingClient.kernel.inspect).mockRejectedValue(
      new Error("kernel down"),
    );
    vi.mocked(failingClient.content.list).mockRejectedValue(
      new Error("list boom"),
    );
    vi.mocked(failingClient.session.inspect).mockResolvedValue({
      process: {
        sessionId: "sess-exited",
        appCid: "bafyapp1",
        argv: [],
        state: {
          kind: "exited",
          endedAt: "2026-01-01T00:01:00Z",
          exit: { kind: "code", code: 0 },
        },
        startedAt: "2026-01-01T00:00:00Z",
      },
      cursor: "cur-1",
    });
    vi.mocked(failingClient.session.list).mockRejectedValue(
      new Error("sess boom"),
    );
    vi.mocked(failingClient.trust.inspect).mockRejectedValue(
      new Error("trust boom"),
    );
    const sCtrl = new AbortController();
    const sTracker = new ConsoleEventTracker({
      client: failingClient,
      signal: sCtrl.signal,
    });
    const service = new SystemConsoleService({
      client: failingClient,
      signal: sCtrl.signal,
      appCid: "bafyapp1",
      events: sTracker,
    });

    await expect(service.kernelOverview()).rejects.toThrow(ConsoleToolError);
    await expect(
      service.contentBrowse({ action: "list", root: "bafyhead1", path: "/" }),
    ).rejects.toThrow(ConsoleToolError);
    const badUtf8 = await service.contentBrowse({
      action: "preview",
      root: "bafyhead1",
      path: "/bad.bin",
    });
    expect(badUtf8).toMatchObject({
      action: "preview",
      preview: { kind: "binary" },
    });
    await expect(service.sessionQuery({ action: "list" })).rejects.toThrow(
      ConsoleToolError,
    );
    await expect(
      service.sessionKill("sess-exited", "wrong", true),
    ).rejects.toThrow(ConsoleToolError);
    await expect(
      service.sessionKill("sess-exited", "sess-exited", false),
    ).rejects.toThrow(ConsoleToolError);
    await expect(
      service.sessionKill("sess-exited", "sess-exited", true),
    ).rejects.toThrow(/already exited/i);
    await expect(service.trustOverview({ action: "inspect" })).rejects.toThrow(
      ConsoleToolError,
    );
    await sTracker.stop();
  });

  it("covers stream truncation, event topic routing, empty logs, and trust list pagination", async () => {
    const client = createFakeKernelClient({
      subscribeEvents: vi.fn().mockImplementation(async function* (opts?: {
        signal?: AbortSignal;
      }) {
        yield { id: "e1", event: "content.headChanged", data: "{}" };
        yield { id: "e2", event: "session.stateChanged", data: "{}" };
        yield { id: "e3", event: "trust.changed", data: "{}" };
        yield { id: "e4", event: "other.unknown", data: "{}" };
        await new Promise<void>((resolve) => {
          if (opts?.signal?.aborted) {
            resolve();
            return;
          }
          opts?.signal?.addEventListener(
            "abort",
            () => {
              resolve();
            },
            {
              once: true,
            },
          );
        });
      }),
      downloadFile: vi.fn().mockResolvedValue({
        status: 206,
        rootCid: "bafyhead1",
        nodeCid: "bafytrunc",
        contentLength: 100,
        contentRange: "bytes 0-9/100",
        stream: Readable.from([
          "hello",
          new Uint8Array([32, 119, 111, 114, 108, 100, 33]),
        ]),
      }),
    });
    vi.mocked(client.session.readLogs).mockResolvedValue({
      first: "10",
      next: "10",
      end: "10",
      cursor: "cur-log",
      data: "",
    });

    const ctrl = new AbortController();
    const tracker = new ConsoleEventTracker({ client, signal: ctrl.signal });
    await vi.waitFor(() => {
      expect(tracker.snapshot().lastCursor).toBe("e4");
    });
    expect(tracker.snapshot()).toMatchObject({
      connected: true,
      contentVersion: 1,
      sessionsVersion: 1,
      trustVersion: 1,
    });

    const service = new SystemConsoleService({
      client,
      signal: ctrl.signal,
      appCid: null,
      events: tracker,
    });

    const preview = await service.contentBrowse({
      action: "preview",
      root: "bafyhead1",
      path: "/trunc.txt",
      maxBytes: 8,
    });
    expect(preview).toMatchObject({
      action: "preview",
      preview: {
        kind: "text",
        text: "hello wo",
        truncated: true,
        totalSize: 100,
      },
    });

    const logs = await service.sessionQuery({
      action: "read_logs",
      sessionId: "sess-1",
      offset: "0",
      limit: 64,
    });
    expect(logs).toMatchObject({
      action: "read_logs",
      text: "",
      byteLength: 0,
      gapDetected: true,
      hasMore: false,
    });

    const decisions = await service.trustOverview({
      action: "list_decisions",
      appCid: "bafyapp1",
      deviceId: null,
      after: "cur-0",
      limit: 10,
    });
    expect(decisions.action).toBe("list_decisions");

    // Inspect session + read_logs without offset
    const inspected = await service.sessionQuery({
      action: "inspect",
      sessionId: "sess-1",
    });
    expect(inspected.action).toBe("inspect");
    const defaultLogs = await service.sessionQuery({
      action: "read_logs",
      sessionId: "sess-1",
    });
    expect(defaultLogs.action).toBe("read_logs");

    // classifyKernelError with string and AbortError
    expect(classifyKernelError("plain-failure").code).toBe(
      "KERNEL_UNAVAILABLE",
    );
    expect(
      classifyKernelError(
        Object.assign(new Error("aborted"), { name: "AbortError" }),
      ).code,
    ).toBe("CANCELLED");

    // Unparseable content-range total and stream with extra chunk after exact fill
    vi.spyOn(client, "downloadFile").mockResolvedValueOnce({
      status: 206,
      rootCid: "bafyhead1",
      nodeCid: "bafyrange",
      etag: '"etag-1"',
      acceptRanges: "bytes",
      contentLength: 10,
      contentRange: "bytes 0-3/*",
      stream: Readable.from(["abcd", "efgh"]),
    });
    const exactFill = await service.contentBrowse({
      action: "preview",
      root: "bafyhead1",
      path: "/exact.txt",
      maxBytes: 4,
    });
    expect(exactFill).toMatchObject({
      action: "preview",
      preview: { kind: "text", text: "abcd", truncated: true, totalSize: null },
    });

    expect(normalizeContentPath("//")).toBe("/");
    expect(() => normalizeContentPath("///")).toThrow(ConsoleToolError);
    expect(decodeRosterJws("!.b.c", "dev-1").status).toBe("parse_error");
    expect(decodeDecisionJws("!.b.c").status).toBe("parse_error");

    await tracker.stop();
  });
});
