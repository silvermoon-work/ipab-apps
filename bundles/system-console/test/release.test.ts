import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { kernelFixture } from "../../../test/mcp-fixture.js";
import { CONSOLE_VIEW_URI } from "../src/shared/model.js";

const APP_CAR_PATH = resolve(import.meta.dirname, "..", "dist", "app.car");

describe(
  "system-console real ipab-kernel E2E",
  { tags: ["release-e2e"] },
  () => {
    it("launches built dist/app.car under ipab-kernel and serves all console tools", async () => {
      expect(existsSync(APP_CAR_PATH)).toBe(true);
      const fixture = await kernelFixture();
      try {
        const appCid = await fixture.uploadCar(APP_CAR_PATH);
        await fixture.approveApp(appCid);
        const session = await fixture.startMcpSession(appCid, [
          "--app-cid",
          appCid,
        ]);
        try {
          await session.initialize();

          const tools = await session.listTools();
          expect(tools.map((t) => t.name)).toEqual(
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

          const resource = await session.readResource(CONSOLE_VIEW_URI);
          expect(resource.contents.length).toBe(1);
          const bootstrapHtml = resource.contents[0]?.text ?? "";
          expect(bootstrapHtml).toContain("<!doctype html>");
          expect(Buffer.byteLength(bootstrapHtml, "utf8")).toBeLessThan(65_536);

          // Full UI reassembly via ui_asset_chunk
          const firstChunk = await session.callTool("ui_asset_chunk", {
            part: 0,
          });
          expect(firstChunk.isError).toBeFalsy();
          const chunkMeta = firstChunk.structuredContent as {
            readonly part: number;
            readonly count: number;
            readonly totalBytes: number;
            readonly dataBase64: string;
          };
          expect(chunkMeta.part).toBe(0);
          expect(chunkMeta.count).toBeGreaterThan(0);
          const uiParts: Buffer[] = [
            Buffer.from(chunkMeta.dataBase64, "base64"),
          ];
          for (let part = 1; part < chunkMeta.count; part += 1) {
            const nextChunk = await session.callTool("ui_asset_chunk", {
              part,
            });
            expect(nextChunk.isError).toBeFalsy();
            expect(
              Buffer.byteLength(JSON.stringify(nextChunk), "utf8"),
            ).toBeLessThanOrEqual(65_536);
            const payload = nextChunk.structuredContent as {
              readonly dataBase64: string;
            };
            uiParts.push(Buffer.from(payload.dataBase64, "base64"));
          }
          const fullUiHtml = Buffer.concat(uiParts).toString("utf8");
          expect(Buffer.byteLength(fullUiHtml, "utf8")).toBe(
            chunkMeta.totalBytes,
          );
          expect(fullUiHtml).toContain("<!doctype html>");
          expect(fullUiHtml).toContain('<div id="console"></div>');

          const overview = await session.callTool("kernel_overview", {});
          expect(overview.isError).toBeFalsy();
          const overviewBody = overview.structuredContent as {
            readonly reachable: boolean;
            readonly info: {
              readonly abiVersion: string;
              readonly deviceId: string;
              readonly headCid: string;
            };
          };
          expect(overviewBody.reachable).toBe(true);
          expect(overviewBody.info.abiVersion).toBe("1.0.0");

          const initialEvents = await session.callTool("console_events", {});
          expect(initialEvents.isError).toBeFalsy();
          const initialEventsState = initialEvents.structuredContent as {
            readonly version: number;
            readonly connected: boolean;
            readonly sessionsVersion: number;
            readonly lastCursor: string | null;
          };
          expect(typeof initialEventsState.version).toBe("number");

          const list = await session.callTool("content_browse", {
            action: "list",
            root: appCid,
            path: "/",
          });
          expect(list.isError).toBeFalsy();
          expect(list.structuredContent).toMatchObject({
            action: "list",
            root: appCid,
          });

          const inspect = await session.callTool("content_browse", {
            action: "inspect",
            root: appCid,
            path: "/app.mjs",
          });
          expect(inspect.isError).toBeFalsy();

          const preview = await session.callTool("content_browse", {
            action: "preview",
            root: appCid,
            path: "/app.mjs",
            maxBytes: 256,
          });
          expect(preview.isError).toBeFalsy();

          const probe = await session.callTool("content_browse", {
            action: "probe",
            cids: [appCid],
          });
          expect(probe.isError).toBeFalsy();
          expect(probe.structuredContent).toMatchObject({
            action: "probe",
            items: [{ cid: appCid, state: "complete" }],
          });

          const sessions = await session.callTool("session_query", {
            action: "list",
          });
          expect(sessions.isError).toBeFalsy();

          const sessionInspect = await session.callTool("session_query", {
            action: "inspect",
            sessionId: session.sessionId,
          });
          expect(sessionInspect.isError).toBeFalsy();

          const sessionLogs = await session.callTool("session_query", {
            action: "read_logs",
            sessionId: session.sessionId,
          });
          expect(sessionLogs.isError).toBeFalsy();

          const badStop = await session.callTool("session_stop", {
            sessionId: session.sessionId,
            confirmSessionId: "mismatch",
          });
          expect(badStop.isError).toBe(true);

          // Independent target sessions: verify session_stop, session_kill, and event refresh
          const targetToStop = await fixture.startMcpSession(appCid, [
            "--app-cid",
            appCid,
          ]);
          const targetToKill = await fixture.startMcpSession(appCid, [
            "--app-cid",
            appCid,
          ]);
          try {
            await targetToStop.initialize();
            await targetToKill.initialize();

            const stopRes = await session.callTool("session_stop", {
              sessionId: targetToStop.sessionId,
              confirmSessionId: targetToStop.sessionId,
            });
            expect(stopRes.isError).toBeFalsy();

            const killRes = await session.callTool("session_kill", {
              sessionId: targetToKill.sessionId,
              confirmSessionId: targetToKill.sessionId,
              confirmKill: true,
            });
            expect(killRes.isError).toBeFalsy();

            const waitExited = async (targetId: string) => {
              const deadline = Date.now() + 10_000;
              for (;;) {
                const res = await session.callTool("session_query", {
                  action: "inspect",
                  sessionId: targetId,
                });
                expect(res.isError).toBeFalsy();
                const stateKind = (
                  res.structuredContent as {
                    readonly process: {
                      readonly state: { readonly kind: string };
                    };
                  }
                ).process.state.kind;
                if (stateKind === "exited") return;
                if (Date.now() >= deadline) {
                  throw new Error(
                    `Target session ${targetId} did not exit (state=${stateKind})`,
                  );
                }
                await new Promise((r) => setTimeout(r, 50));
              }
            };
            await waitExited(targetToStop.sessionId);
            await waitExited(targetToKill.sessionId);

            // Verify console_events reflects live session invalidation refresh
            const eventsDeadline = Date.now() + 5_000;
            let refreshedState = initialEventsState;
            for (;;) {
              const refreshedEvents = await session.callTool(
                "console_events",
                {},
              );
              expect(refreshedEvents.isError).toBeFalsy();
              refreshedState = refreshedEvents.structuredContent as {
                readonly version: number;
                readonly connected: boolean;
                readonly sessionsVersion: number;
                readonly lastCursor: string | null;
              };
              if (
                refreshedState.sessionsVersion >
                  initialEventsState.sessionsVersion &&
                refreshedState.version > initialEventsState.version
              ) {
                break;
              }
              if (Date.now() >= eventsDeadline) {
                break;
              }
              await new Promise((r) => setTimeout(r, 50));
            }
            expect(refreshedState.sessionsVersion).toBeGreaterThan(
              initialEventsState.sessionsVersion,
            );
            expect(refreshedState.version).toBeGreaterThan(
              initialEventsState.version,
            );
          } finally {
            await targetToStop.stop().catch(() => {});
            await targetToKill.stop().catch(() => {});
          }

          const trustInspect = await session.callTool("trust_overview", {
            action: "inspect",
          });
          expect(trustInspect.isError).toBeFalsy();

          const trustEval = await session.callTool("trust_overview", {
            action: "evaluate",
            appCid,
            deviceId: overviewBody.info.deviceId,
          });
          expect(trustEval.isError).toBeFalsy();
        } finally {
          await session.stop();
        }
      } finally {
        await fixture.close();
      }
    }, 60_000);
  },
);
