import { JSDOM } from "jsdom";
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
              "l1_host_status",
              "l1_services",
              "l1_activities",
              "l1_apps_bindings",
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
          const targetToKill = await fixture.startMcpSession(
            appCid,
            ["--app-cid", appCid],
            { expectExit: "killed" },
          );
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

            await fixture.waitForSessionExit(targetToStop.sessionId, {
              expect: "normal",
            });
            await fixture.waitForSessionExit(targetToKill.sessionId, {
              expect: "killed",
            });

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

          // Verify resources/system-app.json manifest is packed in dist/app.car
          const sysAppPreview = await session.callTool("content_browse", {
            action: "preview",
            root: appCid,
            path: "/resources/system-app.json",
          });
          expect(sysAppPreview.isError).toBeFalsy();
          const sysAppText = (
            sysAppPreview.structuredContent as {
              readonly preview: {
                readonly kind: string;
                readonly text?: string;
              };
            }
          ).preview.text;
          expect(sysAppText).toBeDefined();
          expect(JSON.parse(sysAppText!)).toMatchObject({
            format: 1,
            name: "system-console",
            kernelAbi: "^1.0.0",
            bindings: [],
          });

          // Verify L1 tools degrade gracefully under L0-only kernelFixture
          const l1Host = await session.callTool("l1_host_status", {});
          expect(l1Host.isError).toBeFalsy();
          expect(
            Buffer.byteLength(JSON.stringify(l1Host), "utf8"),
          ).toBeLessThanOrEqual(65_536);
          expect(l1Host.structuredContent).toMatchObject({
            available: false,
          });

          const l1Svcs = await session.callTool("l1_services", {
            action: "list",
          });
          expect(l1Svcs.isError).toBeFalsy();
          expect(l1Svcs.structuredContent).toMatchObject({
            action: "list",
            available: false,
          });

          const l1Acts = await session.callTool("l1_activities", {
            action: "list",
          });
          expect(l1Acts.isError).toBeFalsy();
          expect(l1Acts.structuredContent).toMatchObject({
            action: "list",
            available: false,
          });

          const l1Apps = await session.callTool("l1_apps_bindings", {});
          expect(l1Apps.isError).toBeFalsy();
          expect(l1Apps.structuredContent).toMatchObject({
            apps: [],
            bindings: [],
            fallback: { status: "unset" },
          });

          // Built-CAR browser bootstrap regression: execute unchanged bootstrap HTML
          // served by dist/app.car, hydrate all ui_asset_chunk parts over an MCP Apps
          // parent bridge, and verify #console auto-mounts ConsoleApp and calls kernel_overview.
          const calledTools: string[] = [];
          const bridgeErrors: string[] = [];
          let dom: JSDOM | null = null;
          try {
            let parentWinRef: (Window & typeof globalThis) | null = null;
            const parentBridge = {
              postMessage(message: unknown) {
                if (typeof message !== "object" || message === null) {
                  return;
                }
                const msg = message as {
                  readonly jsonrpc?: string;
                  readonly id?: string | number;
                  readonly method?: string;
                  readonly params?: Record<string, unknown>;
                };
                if (msg.jsonrpc !== "2.0" || msg.id === undefined) {
                  return;
                }
                const reply = (payload: Record<string, unknown>) => {
                  const target = parentWinRef;
                  if (!target) return;
                  queueMicrotask(() => {
                    target.dispatchEvent(
                      new target.MessageEvent("message", {
                        data: { jsonrpc: "2.0", id: msg.id, ...payload },
                        origin: "http://localhost",
                        source: parentBridge as unknown as Window,
                      }),
                    );
                  });
                };

                if (msg.method === "ui/initialize") {
                  reply({
                    result: {
                      protocolVersion: "2026-01-26",
                      hostInfo: { name: "release-e2e-host", version: "1.0.0" },
                      hostCapabilities: {},
                    },
                  });
                  return;
                }

                if (msg.method === "tools/call") {
                  const rawName = msg.params?.["name"];
                  const toolName = typeof rawName === "string" ? rawName : "";
                  const toolArgs =
                    (msg.params?.["arguments"] as
                      Record<string, unknown> | undefined) ?? {};
                  calledTools.push(toolName);
                  void session
                    .callTool(toolName, toolArgs)
                    .then((res) => {
                      reply({ result: res });
                    })
                    .catch((err: unknown) => {
                      const text =
                        err instanceof Error ? err.message : String(err);
                      bridgeErrors.push(`${toolName}: ${text}`);
                      reply({ error: { code: -32000, message: text } });
                    });
                  return;
                }

                reply({
                  error: {
                    code: -32601,
                    message: `Unsupported method: ${String(msg.method)}`,
                  },
                });
              },
            };

            dom = new JSDOM(bootstrapHtml, {
              url: "http://localhost/",
              runScripts: "dangerously",
              pretendToBeVisual: true,
              beforeParse(win) {
                parentWinRef = win;
                Object.defineProperty(win, "parent", {
                  value: parentBridge,
                  configurable: true,
                });
                const winRecord = win as unknown as Record<string, unknown>;
                if (typeof winRecord["TextDecoder"] === "undefined") {
                  winRecord["TextDecoder"] = globalThis.TextDecoder;
                }
                if (typeof winRecord["TextEncoder"] === "undefined") {
                  winRecord["TextEncoder"] = globalThis.TextEncoder;
                }
              },
            });

            const mountDeadline = Date.now() + 15_000;
            while (Date.now() < mountDeadline) {
              const consoleRoot = dom.window.document.querySelector(
                '[data-testid="system-console"]',
              );
              const text = dom.window.document.body.textContent;
              if (
                consoleRoot &&
                calledTools.includes("kernel_overview") &&
                text.includes(overviewBody.info.deviceId)
              ) {
                break;
              }
              await new Promise((r) => setTimeout(r, 50));
            }

            expect(bridgeErrors).toEqual([]);
            expect(
              dom.window.document.getElementById("console"),
            ).not.toBeNull();
            expect(
              dom.window.document.querySelector(
                '[data-testid="system-console"]',
              ),
            ).not.toBeNull();
            expect(calledTools).toContain("ui_asset_chunk");
            expect(calledTools).toContain("kernel_overview");
            expect(dom.window.document.body.textContent).toContain(
              overviewBody.info.deviceId,
            );
          } finally {
            dom?.window.close();
          }
        } finally {
          await session.stop();
        }
      } finally {
        await fixture.close();
      }
    }, 60_000);

    it("launches built dist/app.car without --app-cid (default ipab exec) and serves MCP Apps UI", async () => {
      expect(existsSync(APP_CAR_PATH)).toBe(true);
      const fixture = await kernelFixture();
      try {
        const appCid = await fixture.uploadCar(APP_CAR_PATH);
        await fixture.approveApp(appCid);

        // Default L1 `ipab exec system-console` passes only --ipab-* host markers, no --app-cid.
        const defaultExecSession = await fixture.startMcpSession(appCid, [
          "--ipab-run-id=11111111-1111-4111-8111-111111111111",
          "--ipab-activity-id=22222222-2222-4222-8222-222222222222",
        ]);
        try {
          await defaultExecSession.initialize();
          const resource =
            await defaultExecSession.readResource(CONSOLE_VIEW_URI);
          expect(resource.contents.length).toBe(1);
          expect(resource.contents[0]?.mimeType).toBe(
            "text/html;profile=mcp-app",
          );
          const defaultHtml = resource.contents[0]?.text ?? "";
          expect(defaultHtml).toContain("<!doctype html>");
          expect(defaultHtml).toContain("IPAB System Console");

          const chunkRes = await defaultExecSession.callTool("ui_asset_chunk", {
            part: 0,
          });
          expect(chunkRes.isError).toBeFalsy();
          expect(
            (chunkRes.structuredContent as { readonly count: number }).count,
          ).toBeGreaterThan(0);

          const overview = await defaultExecSession.callTool(
            "kernel_overview",
            {},
          );
          expect(overview.isError).toBeFalsy();
          expect(
            (
              overview.structuredContent as {
                readonly reachable: boolean;
                readonly appCid: string | null;
              }
            ).reachable,
          ).toBe(true);
          expect(
            (
              overview.structuredContent as {
                readonly appCid: string | null;
              }
            ).appCid,
          ).toBe(appCid);
        } finally {
          await defaultExecSession.stop();
        }

        // Bare launch with empty argv (no --app-cid, no --ipab-* markers).
        const bareSession = await fixture.startMcpSession(appCid, []);
        try {
          await bareSession.initialize();
          const resource = await bareSession.readResource(CONSOLE_VIEW_URI);
          expect(resource.contents.length).toBe(1);
          const bareHtml = resource.contents[0]?.text ?? "";
          expect(bareHtml).toContain("<!doctype html>");
          expect(bareHtml).toContain("IPAB System Console");
          const overview = await bareSession.callTool("kernel_overview", {});
          expect(overview.isError).toBeFalsy();
          expect(
            (overview.structuredContent as { readonly appCid: string | null })
              .appCid,
          ).toBe(appCid);
        } finally {
          await bareSession.stop();
        }
      } finally {
        await fixture.close();
      }
    }, 60_000);
  },
);
