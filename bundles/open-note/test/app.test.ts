import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeSchema } from "@ipab/bundle/data";
import {
  runViewer,
  type ViewerHostContext,
  type ViewerPendingDraftInfo,
  type ShutdownRequest,
} from "@ipab/viewer-sdk";
import { IPAB_MCP_CHANNEL_NAME, MCP_APPS_MIME_TYPE } from "@ipab/viewer-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { mcpFixture } from "../../../test/mcp-fixture.js";
import {
  NOTE_VIEWER_ASSET_PATH,
  NOTE_VIEWER_VIEW_URI,
  noteViewer,
} from "../src/app.js";
import { cid as fixtureNoteCid, fixture as noteFixture } from "./fixtures.js";

interface ChannelEndpointLike {
  readonly closed: boolean;
  send(message: Record<string, unknown>): Promise<void>;
  onMessage(listener: (message: Record<string, unknown>) => void): () => void;
  onClose(listener: (reason?: string) => void): () => void;
  close(reason?: string): Promise<void>;
}

function createEndpointTransport(endpoint: ChannelEndpointLike): Transport {
  let unsubMessage: (() => void) | undefined;
  let unsubClose: (() => void) | undefined;
  const transport: Transport = {
    start() {
      unsubMessage = endpoint.onMessage((message) => {
        transport.onmessage?.(message as unknown as JSONRPCMessage);
      });
      unsubClose = endpoint.onClose(() => {
        transport.onclose?.();
      });
      return Promise.resolve();
    },
    send(message) {
      return endpoint.send(
        JSON.parse(JSON.stringify(message)) as Record<string, unknown>,
      );
    },
    async close() {
      unsubMessage?.();
      unsubClose?.();
      if (!endpoint.closed) {
        await endpoint.close("client-closed");
      }
    },
  };
  return transport;
}

const cliEntry = join(
  dirname(fileURLToPath(import.meta.resolve("@ipab/cli/package.json"))),
  "dist",
  "main.js",
);

const cidResult = z.object({ cid: z.string() });
const schemaResult = z.object({ schemaCid: z.string() });
const sessionIdResult = z.object({ sessionId: z.string() });
const sessionDetail = z.object({
  session: z.object({
    status: z.string(),
    outputCid: z.string().nullable().optional(),
  }),
  tools: z.array(z.object({ name: z.string() })),
  views: z.array(z.object({ uri: z.string() })),
});

describe(
  "real single-track Open Note App CAR over Daemon MCP and openChannel(ipab.mcp)",
  { tags: ["release-e2e"] },
  () => {
    it.each([
      { file: "note.car", version: 1 },
      { file: "note-v2.car", version: 2 },
    ])(
      "preserves format v$version and unrelated files through updates, save and close",
      { timeout: 60_000 },
      async ({ file, version }) => {
        const work = await mcpFixture(cliEntry);
        try {
          const car = (name: string) =>
            fileURLToPath(new URL(`../dist/${name}`, import.meta.url));
          const bundleCid = cidResult.parse(
            await work.command(["bundle", "import", car(file)]),
          ).cid;
          const inspected = schemaResult.parse(
            await work.command(["bundle", "inspect", bundleCid]),
          );

          const started = await work.client.callTool({
            name: "session_exec",
            arguments: {
              app: car("app.car"),
              argv: [bundleCid],
              openBrowser: false,
            },
          });
          expect(started.isError, JSON.stringify(started)).not.toBe(true);
          const { sessionId } = sessionIdResult.parse(
            started.structuredContent,
          );

          const inspect = async () => {
            const detail = await work.client.callTool({
              name: "session_inspect",
              arguments: { sessionId },
            });
            expect(detail.isError, JSON.stringify(detail)).not.toBe(true);
            return sessionDetail.parse(detail.structuredContent);
          };

          const detail = await inspect();
          expect(detail.tools.map((tool) => tool.name)).toEqual([
            "show_note",
            "read_entry",
            "update_note",
            "save",
            "load_bundle",
            "set_citations",
          ]);
          expect(detail.views.map((view) => view.uri)).toContain(
            NOTE_VIEWER_VIEW_URI,
          );

          const view = await work.client.callTool({
            name: "session_ui_read_resource",
            arguments: { sessionId, uri: NOTE_VIEWER_VIEW_URI },
          });
          expect(view.isError, JSON.stringify(view)).not.toBe(true);
          const resource = z
            .object({
              contents: z.array(
                z.object({
                  uri: z.string(),
                  mimeType: z.string(),
                  text: z.string(),
                }),
              ),
            })
            .parse(view.structuredContent);
          expect(resource.contents[0]).toMatchObject({
            uri: NOTE_VIEWER_VIEW_URI,
            mimeType: MCP_APPS_MIME_TYPE,
            text: expect.stringContaining("open-note-root") as unknown,
          });

          const uiCall = async (
            tool: string,
            args: Record<string, unknown> = {},
          ) => {
            const result = await work.client.callTool({
              name: ["update_note", "save"].includes(tool)
                ? "session_call"
                : "session_ui_call",
              arguments: { sessionId, tool, arguments: args },
            });
            expect(result.isError, JSON.stringify(result)).not.toBe(true);
            return result;
          };

          expect((await uiCall("read_entry")).structuredContent).toMatchObject({
            title: expect.stringContaining("Hello, Open") as unknown,
            text: expect.any(String) as unknown,
          });

          const first = { title: "First edit", text: "Body one" };
          await uiCall("update_note", first);
          expect(
            (await uiCall("session_state")).structuredContent,
          ).toMatchObject({
            model: first,
            meta: { revision: 1, dirty: true },
          });

          const changed = {
            title: "Shared edit",
            text: "<script>not executable</script>",
          };
          await uiCall("update_note", changed);
          expect(
            (await uiCall("session_state")).structuredContent,
          ).toMatchObject({
            model: changed,
            meta: { revision: 2, dirty: true },
          });

          const saved = z
            .object({ status: z.literal("saved"), bundleCid: z.string() })
            .parse((await uiCall("save")).structuredContent);

          const closed = z
            .object({ status: z.literal("closed"), bundleCid: z.string() })
            .parse((await uiCall("close")).structuredContent);
          expect(closed.bundleCid).toBe(saved.bundleCid);
          expect(closed.bundleCid).not.toBe(bundleCid);

          await vi.waitFor(
            async () => {
              const after = await inspect();
              expect(after.session.status).toBe("finished");
              expect(after.session.outputCid).toBe(closed.bundleCid);
            },
            { timeout: 10_000 },
          );

          const exported = join(work.root, "exported");
          await work.command([
            "fs",
            "get",
            closed.bundleCid,
            "--output",
            exported,
          ]);
          expect(
            JSON.parse(await readFile(join(exported, "note.json"), "utf8")),
          ).toEqual(
            version === 1
              ? changed
              : {
                  version: 2,
                  title: changed.title,
                  body: { text: changed.text },
                },
          );
          expect(await readFile(join(exported, "companion.txt"), "utf8")).toBe(
            "This unrelated file must survive note checkpoints and finish unchanged.\n",
          );
          expect(
            schemaResult.parse(
              await work.command(["bundle", "inspect", closed.bundleCid]),
            ).schemaCid,
          ).toBe(inspected.schemaCid);
        } finally {
          await work.close();
        }
      },
    );

    it(
      "closes cleanly without save by submitting inputCid",
      { timeout: 60_000 },
      async () => {
        const work = await mcpFixture(cliEntry);
        try {
          const car = (name: string) =>
            fileURLToPath(new URL(`../dist/${name}`, import.meta.url));
          const bundleCid = cidResult.parse(
            await work.command(["bundle", "import", car("note.car")]),
          ).cid;

          const started = await work.client.callTool({
            name: "session_exec",
            arguments: {
              app: car("app.car"),
              argv: [bundleCid],
              openBrowser: false,
            },
          });
          expect(started.isError, JSON.stringify(started)).not.toBe(true);
          const { sessionId } = sessionIdResult.parse(
            started.structuredContent,
          );

          const updated = await work.client.callTool({
            name: "session_call",
            arguments: {
              sessionId,
              tool: "update_note",
              arguments: { title: "Discarded", text: "Will not be saved" },
            },
          });
          expect(updated.isError, JSON.stringify(updated)).not.toBe(true);

          const closed = await work.client.callTool({
            name: "session_ui_call",
            arguments: { sessionId, tool: "close", arguments: {} },
          });
          expect(closed.isError, JSON.stringify(closed)).not.toBe(true);
          expect(closed.structuredContent).toMatchObject({
            status: "closed",
            bundleCid,
          });

          await vi.waitFor(
            async () => {
              const detail = await work.client.callTool({
                name: "session_inspect",
                arguments: { sessionId },
              });
              expect(detail.isError, JSON.stringify(detail)).not.toBe(true);
              const parsed = sessionDetail.parse(detail.structuredContent);
              expect(parsed.session.status).toBe("finished");
              expect(parsed.session.outputCid).toBe(bundleCid);
            },
            { timeout: 10_000 },
          );
        } finally {
          await work.close();
        }
      },
    );
  },
);

function createInMemoryChannelPair(name: string) {
  let closed = false;
  const leftMessages = new Set<(message: Record<string, unknown>) => void>();
  const rightMessages = new Set<(message: Record<string, unknown>) => void>();
  const leftQueue: Record<string, unknown>[] = [];
  const rightQueue: Record<string, unknown>[] = [];
  const leftCloses = new Set<(reason?: string) => void>();
  const rightCloses = new Set<(reason?: string) => void>();

  const closeAll = (reason?: string) => {
    if (closed) return;
    closed = true;
    for (const listener of [...leftCloses]) listener(reason);
    for (const listener of [...rightCloses]) listener(reason);
    leftMessages.clear();
    rightMessages.clear();
    leftQueue.length = 0;
    rightQueue.length = 0;
    leftCloses.clear();
    rightCloses.clear();
  };

  const makeSide = (
    channelId: string,
    myMessages: Set<(message: Record<string, unknown>) => void>,
    myQueue: Record<string, unknown>[],
    peerMessages: Set<(message: Record<string, unknown>) => void>,
    peerQueue: Record<string, unknown>[],
    myCloses: Set<(reason?: string) => void>,
  ) => ({
    channelId,
    name,
    get closed() {
      return closed;
    },
    send(message: Record<string, unknown>) {
      if (closed) return Promise.reject(new Error("Channel closed"));
      const cloned = structuredClone(message);
      queueMicrotask(() => {
        if (closed) return;
        if (peerMessages.size === 0) {
          peerQueue.push(cloned);
          return;
        }
        for (const listener of [...peerMessages]) listener(cloned);
      });
      return Promise.resolve();
    },
    onMessage(listener: (message: Record<string, unknown>) => void) {
      if (closed) return () => {};
      myMessages.add(listener);
      if (myQueue.length > 0) {
        const queued = myQueue.splice(0, myQueue.length);
        queueMicrotask(() => {
          if (closed) return;
          for (const message of queued) listener(message);
        });
      }
      return () => {
        myMessages.delete(listener);
      };
    },
    onClose(listener: (reason?: string) => void) {
      if (closed) return () => {};
      myCloses.add(listener);
      return () => {
        myCloses.delete(listener);
      };
    },
    close(reason?: string) {
      closeAll(reason);
      return Promise.resolve();
    },
  });

  return {
    appChannel: makeSide(
      "ch-open-note-app",
      leftMessages,
      leftQueue,
      rightMessages,
      rightQueue,
      leftCloses,
    ),
    hostChannel: makeSide(
      "ch-open-note-host",
      rightMessages,
      rightQueue,
      leftMessages,
      leftQueue,
      rightCloses,
    ),
  };
}

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

describe(
  "TC-29: open-note graceful shutdown negotiation & draft recovery",
  { tags: ["mock"] },
  () => {
    it("hot-exits dirty edits with DRAFT_SUSPENDED, recovers draft on reopen, and clean-closes after explicit save", async () => {
      const initial = await noteFixture(1);
      const initialCid = fixtureNoteCid;
      const appCid = (
        await encodeSchema({
          contentType: "application/json",
          schema: { const: "open-note-app-cid" },
        })
      ).cid.toString();
      const targetUri = "ipab://local/demo/tc29-note";
      const snapshots = new Map<string, Record<string, Uint8Array>>([
        [initialCid, { ...initial.files }],
      ]);
      let deriveCounter = 0;
      let remoteTargetCid = initialCid;
      let storedDraft: ViewerPendingDraftInfo | null = null;
      const getStoredDraft = (): ViewerPendingDraftInfo | null => storedDraft;

      type RegisteredShutdownHandler = Parameters<
        NonNullable<ViewerHostContext["onShutdownRequest"]>
      >[0];

      const createRunHost = () => {
        const { appChannel, hostChannel } = createInMemoryChannelPair(
          IPAB_MCP_CHANNEL_NAME,
        );
        let registeredHandler: RegisteredShutdownHandler | undefined;
        let resolveHandler!: (handler: RegisteredShutdownHandler) => void;
        const handlerReady = new Promise<RegisteredShutdownHandler>(
          (resolve) => {
            resolveHandler = resolve;
          },
        );
        const disposeShutdown = vi.fn();
        const cancelOpenSession = vi.fn(() => Promise.resolve());
        const submitBundleResult = vi.fn<
          ViewerHostContext["submitBundleResult"]
        >(() => Promise.resolve());
        const saveOpenTarget = vi.fn(
          ({ cid, expectCid }: { cid: string; expectCid: string }) => {
            if (remoteTargetCid !== expectCid) {
              return Promise.resolve({
                status: "conflict" as const,
                uri: targetUri,
                baseCid: expectCid,
                localCid: cid,
                remoteCid: remoteTargetCid,
              });
            }
            const previousCid = remoteTargetCid;
            remoteTargetCid = cid;
            return Promise.resolve({
              status: "saved" as const,
              uri: targetUri,
              cid,
              previousCid,
            });
          },
        );
        const saveOpenDraft = vi.fn(
          ({
            baseCid,
            draftCid,
          }: {
            baseCid: string;
            draftCid: string;
            revision: number;
          }) => {
            storedDraft = {
              baseCid,
              draftCid,
              remoteCid: remoteTargetCid,
              updatedAt: "2026-12-14T15:00:00.000Z",
            };
            return Promise.resolve({
              status: "saved" as const,
              draftPath: "drafts/tc29-note.json",
            });
          },
        );
        const clearOpenDraft = vi.fn(() => {
          storedDraft = null;
          return Promise.resolve();
        });

        const context: ViewerHostContext = {
          abiVersion: 1,
          appCid,
          capabilities: new Set([
            "channels",
            "open-session",
            "shutdown-negotiation",
          ]),
          get(targetCid, path) {
            if (targetCid === appCid && path === NOTE_VIEWER_ASSET_PATH) {
              return Promise.resolve({
                type: "file",
                cid: appCid,
                content: bytesStream(
                  new TextEncoder().encode(
                    '<!doctype html><html><body><div id="open-note-root"></div></body></html>',
                  ),
                ),
              });
            }
            const files = snapshots.get(targetCid);
            if (!files) {
              return Promise.reject(new Error(`Unknown CID: ${targetCid}`));
            }
            if (path === undefined) {
              return Promise.resolve({
                type: "directory",
                cid: targetCid,
                entries: Object.keys(files).map((name) => ({
                  name,
                  type: "file" as const,
                  cid: targetCid,
                })),
              });
            }
            const content = files[path];
            if (!content) {
              return Promise.reject(new Error(`Missing path: ${path}`));
            }
            return Promise.resolve({
              type: "file",
              cid: targetCid,
              content: bytesStream(content),
            });
          },
          put() {
            return Promise.reject(new Error("put is unused by open-note"));
          },
          openChannel(name) {
            expect(name).toBe(IPAB_MCP_CHANNEL_NAME);
            return Promise.resolve(appChannel);
          },
          beginOpenSession() {
            return Promise.resolve();
          },
          cancelOpenSession,
          async deriveBundle(baseCid, replacements) {
            deriveCounter += 1;
            const nextCid = (
              await encodeSchema({
                contentType: "application/json",
                schema: { const: `tc29-derived-${String(deriveCounter)}` },
              })
            ).cid.toString();
            const baseFiles = snapshots.get(baseCid);
            if (!baseFiles) {
              throw new Error(`Missing base CID: ${baseCid}`);
            }
            snapshots.set(nextCid, { ...baseFiles, ...replacements });
            return nextCid;
          },
          submitBundleResult,
          getOpenTarget() {
            return Promise.resolve({
              uri: targetUri,
              writable: true,
              baseCid: remoteTargetCid,
            });
          },
          saveOpenTarget,
          saveOpenDraft,
          getOpenDraft() {
            return Promise.resolve(storedDraft);
          },
          clearOpenDraft,
          onShutdownRequest(handler) {
            registeredHandler = handler;
            resolveHandler(handler);
            return disposeShutdown;
          },
        };

        return {
          context,
          appChannel,
          hostChannel,
          handlerReady,
          getRegisteredHandler: () => registeredHandler,
          disposeShutdown,
          cancelOpenSession,
          submitBundleResult,
          saveOpenTarget,
          saveOpenDraft,
          clearOpenDraft,
        };
      };

      // Step 1 & 2: Dirty negotiation (Hot Exit) preserves draft locally and submits confirmedCid (C0).
      const unsavedEdit = {
        title: "Unsaved Hot Exit",
        text: "# Draft Heading\n\nPreserved across graceful shutdown.",
      };
      const firstRun = createRunHost();
      const firstRunning = runViewer({
        viewer: noteViewer,
        bundleCid: initialCid,
        context: firstRun.context,
      });
      const firstClient = new Client({ name: "tc29-dirty-run", version: "1" });
      await firstClient.connect(createEndpointTransport(firstRun.hostChannel));

      try {
        const firstHandler = await firstRun.handlerReady;
        const editReply = await firstClient.callTool({
          name: "update_note",
          arguments: unsavedEdit,
        });
        expect(editReply.isError).not.toBe(true);

        const dirtyRequest: ShutdownRequest = {
          requestId: "req-tc29-dirty",
          reason: "user_close",
          graceMs: 5_000,
          requestedAt: new Date().toISOString(),
          signal: new AbortController().signal,
        };
        const dirtyDecision = await firstHandler(dirtyRequest);
        expect(dirtyDecision).toMatchObject({
          accepted: true,
          code: "DRAFT_SUSPENDED",
        });
        if (!dirtyDecision || !dirtyDecision.accepted) {
          throw new Error("Expected accepted dirty shutdown decision");
        }
        await dirtyDecision.finalize?.();

        const firstOutcome = await firstRunning;
        expect(firstOutcome).toEqual({
          status: "closed",
          bundleCid: initialCid,
          revision: 1,
        });
        expect(firstRun.submitBundleResult).toHaveBeenCalledTimes(1);
        expect(firstRun.submitBundleResult.mock.calls[0]?.[0]).toBe(initialCid);
        expect(firstRun.saveOpenTarget).not.toHaveBeenCalled();
        expect(remoteTargetCid).toBe(initialCid);
        expect(firstRun.saveOpenDraft).toHaveBeenCalledTimes(1);
        const suspendedDraft = getStoredDraft();
        expect(suspendedDraft).not.toBeNull();
        expect(suspendedDraft?.baseCid).toBe(initialCid);
        expect(suspendedDraft?.draftCid).not.toBe(initialCid);
        expect(firstRun.cancelOpenSession).not.toHaveBeenCalled();
        expect(firstRun.disposeShutdown).toHaveBeenCalledTimes(1);
        expect(firstRun.appChannel.closed).toBe(true);
      } finally {
        await firstClient.close();
      }

      // Step 3 & 4: Reopen with pending draft, restore edits, save to C1, then clean-close.
      const savedDraftCid = getStoredDraft()!.draftCid;
      const secondRun = createRunHost();
      const secondRunning = runViewer({
        viewer: noteViewer,
        bundleCid: initialCid,
        context: secondRun.context,
      });
      const secondClient = new Client({
        name: "tc29-recover-run",
        version: "1",
      });
      await secondClient.connect(
        createEndpointTransport(secondRun.hostChannel),
      );

      try {
        const secondHandler = await secondRun.handlerReady;
        const { tools } = await secondClient.listTools();
        const toolNames = tools.map((tool) => tool.name);
        expect(toolNames).toContain("restore_draft");
        expect(toolNames).toContain("discard_draft");

        const stateBeforeRestore = await secondClient.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(stateBeforeRestore.structuredContent).toMatchObject({
          meta: {
            confirmedCid: initialCid,
            dirty: false,
            pendingDraft: {
              baseCid: initialCid,
              draftCid: savedDraftCid,
            },
          },
        });

        const restored = await secondClient.callTool({
          name: "restore_draft",
          arguments: {},
        });
        expect(restored.isError).not.toBe(true);
        expect(restored.structuredContent).toMatchObject({
          model: unsavedEdit,
          meta: {
            confirmedCid: initialCid,
            dirty: true,
            pendingDraft: null,
          },
        });

        const saved = await secondClient.callTool({
          name: "save",
          arguments: {},
        });
        expect(saved.isError).toBe(false);
        expect(saved.structuredContent).toMatchObject({
          status: "saved",
          uri: targetUri,
        });
        const confirmedCid1 = (
          saved.structuredContent as Record<string, unknown>
        )["bundleCid"] as string;
        expect(confirmedCid1).not.toBe(initialCid);
        expect(remoteTargetCid).toBe(confirmedCid1);
        expect(secondRun.saveOpenTarget).toHaveBeenCalledTimes(1);

        const stateAfterSave = await secondClient.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(stateAfterSave.structuredContent).toMatchObject({
          meta: {
            confirmedCid: confirmedCid1,
            dirty: false,
            pendingDraft: null,
          },
        });

        const cleanRequest: ShutdownRequest = {
          requestId: "req-tc29-clean",
          reason: "user_close",
          graceMs: 5_000,
          requestedAt: new Date().toISOString(),
          signal: new AbortController().signal,
        };
        const cleanDecision = await secondHandler(cleanRequest);
        expect(cleanDecision).toMatchObject({
          accepted: true,
          code: "CLEAN_CLOSE",
        });
        if (!cleanDecision || !cleanDecision.accepted) {
          throw new Error("Expected accepted clean shutdown decision");
        }
        await cleanDecision.finalize?.();

        const secondOutcome = await secondRunning;
        expect(secondOutcome).toEqual({
          status: "closed",
          bundleCid: confirmedCid1,
          revision: 1,
        });
        expect(secondRun.submitBundleResult).toHaveBeenCalledTimes(1);
        expect(secondRun.submitBundleResult.mock.calls[0]?.[0]).toBe(
          confirmedCid1,
        );
        expect(secondRun.saveOpenDraft).not.toHaveBeenCalled();
        expect(secondRun.cancelOpenSession).not.toHaveBeenCalled();
        expect(secondRun.disposeShutdown).toHaveBeenCalledTimes(1);
        expect(secondRun.appChannel.closed).toBe(true);
      } finally {
        await secondClient.close();
      }
    });
  },
);
