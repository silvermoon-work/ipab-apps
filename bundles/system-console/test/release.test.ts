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

          const chunk = await session.callTool("ui_asset_chunk", { part: 0 });
          expect(chunk.isError).toBeFalsy();
          expect(chunk.structuredContent).toMatchObject({ part: 0 });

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

          const events = await session.callTool("console_events", {});
          expect(events.isError).toBeFalsy();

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
    }, 30_000);
  },
);
