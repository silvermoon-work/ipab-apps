import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { mcpFixture } from "../../../test/mcp-fixture.js";
import { VIEW_URI } from "../src/server/app.js";

const cli = join(
  dirname(fileURLToPath(import.meta.resolve("@ipab/cli/package.json"))),
  "dist",
  "main.js",
);
const car = (name: string) =>
  fileURLToPath(new URL(`../dist/${name}.car`, import.meta.url));

describe("Web App CAR over real Daemon MCP", { tags: ["release-e2e"] }, () => {
  it(
    "opens a YAML descriptor via exec and type-routed open, serves its viewer, and closes read-only",
    { timeout: 60_000 },
    async () => {
      const fixture = await mcpFixture(cli);
      let sessionId: string | undefined;
      try {
        const { cid } = z
          .object({ cid: z.string() })
          .parse(await fixture.command(["bundle", "import", car("demo")]));

        const opened = await fixture.client.callTool({
          name: "session_exec",
          arguments: { app: car("app"), argv: [cid], openBrowser: false },
        });
        expect(opened.isError, JSON.stringify(opened)).not.toBe(true);
        sessionId = z
          .object({ sessionId: z.string() })
          .parse(opened.structuredContent).sessionId;

        const shown = await fixture.client.callTool({
          name: "session_ui_call",
          arguments: { sessionId, tool: "show_web_app", arguments: {} },
        });
        expect(shown.structuredContent).toMatchObject({
          title: "Field counter",
          entry: "web/index.html",
          bundleCid: cid,
          readOnly: true,
        });

        const view = await fixture.client.callTool({
          name: "session_ui_read_resource",
          arguments: { sessionId, uri: VIEW_URI },
        });
        expect(view.isError, JSON.stringify(view)).not.toBe(true);
        const resource = z
          .object({ contents: z.array(z.object({ text: z.string() })) })
          .parse(view.structuredContent);
        expect(resource.contents[0]!.text).toContain('id="web-app"');

        const state = await fixture.client.callTool({
          name: "session_ui_call",
          arguments: { sessionId, tool: "session_state", arguments: {} },
        });
        expect(state.structuredContent).toMatchObject({
          model: {
            bundleCid: cid,
            descriptor: {
              version: 1,
              title: "Field counter",
              entry: "web/index.html",
            },
          },
          meta: { status: "open" },
        });

        const viewed = await fixture.client.callTool({
          name: "session_view",
          arguments: { sessionId },
        });
        expect(viewed.isError, JSON.stringify(viewed)).not.toBe(true);
        const { frameUrl } = z
          .object({ frameUrl: z.string() })
          .parse(viewed.structuredContent);
        const servedView = await fetch(frameUrl);
        expect(servedView.status).toBe(200);
        expect(await servedView.text()).toContain('id="web-app"');

        const closed = await fixture.client.callTool({
          name: "session_close",
          arguments: { sessionId },
        });
        expect(closed.isError, JSON.stringify(closed)).not.toBe(true);
        await vi.waitFor(async () => {
          const detail = await fixture.client.callTool({
            name: "session_inspect",
            arguments: { sessionId },
          });
          expect(detail.structuredContent).toMatchObject({
            session: { status: "finished", outputCid: cid },
          });
        });
        sessionId = undefined;

        const appBundle = z
          .object({ cid: z.string() })
          .parse(await fixture.command(["bundle", "import", car("app")]));
        const inspected = z
          .object({ schemaCid: z.string() })
          .parse(await fixture.command(["bundle", "inspect", cid]));
        await fixture.command([
          "binding",
          "set",
          inspected.schemaCid,
          appBundle.cid,
          "--swarm",
          "local",
        ]);
        const routed = await fixture.client.callTool({
          name: "session_open",
          arguments: { target: cid, swarm: "local", openBrowser: false },
        });
        expect(routed.isError, JSON.stringify(routed)).not.toBe(true);
        sessionId = z
          .object({ sessionId: z.string() })
          .parse(routed.structuredContent).sessionId;
        const routedClose = await fixture.client.callTool({
          name: "session_close",
          arguments: { sessionId },
        });
        expect(routedClose.isError, JSON.stringify(routedClose)).not.toBe(true);
        sessionId = undefined;
      } finally {
        if (sessionId)
          await fixture.client.callTool({
            name: "session_close",
            arguments: { sessionId },
          });
        await fixture.close();
      }
    },
  );
});
