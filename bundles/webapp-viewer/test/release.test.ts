import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { kernelFixture } from "../../../test/mcp-fixture.js";
import { VIEW_URI } from "../src/server/app.js";

const car = (name: string) =>
  fileURLToPath(new URL(`../dist/${name}.car`, import.meta.url));

describe("Web App CAR over real ipab-kernel", { tags: ["release-e2e"] }, () => {
  it(
    "imports demo and app CARs, opens read-only viewer session, serves MCP tools/UI within payload budget, and stops cleanly",
    { timeout: 60_000 },
    async () => {
      const fixture = await kernelFixture();
      try {
        const appCid = await fixture.uploadCar(car("app"));
        const demoCid = await fixture.uploadCar(car("demo"));
        await fixture.approveApp(appCid);

        const session = await fixture.startMcpSession(appCid, [
          "--app-cid",
          appCid,
          demoCid,
        ]);
        try {
          await session.initialize();

          const shown = await session.callTool("show_web_app", {});
          expect(shown.isError).not.toBe(true);
          expect(shown.structuredContent).toMatchObject({
            title: "Field counter",
            entry: "web/index.html",
            bundleCid: demoCid,
            readOnly: true,
          });

          const descriptor = await session.callTool("read_descriptor", {});
          expect(descriptor.isError).not.toBe(true);
          expect(descriptor.structuredContent).toMatchObject({
            title: "Field counter",
            entry: "web/index.html",
            bundleCid: demoCid,
            readOnly: true,
          });

          const view = await session.readResource(VIEW_URI);
          const viewHtml = view.contents[0]?.text ?? "";
          expect(viewHtml).toContain("<!doctype html>");
          expect(Buffer.byteLength(viewHtml, "utf8")).toBeLessThan(65_536);

          // Verify chunked UI asset reassembly via ui_asset_chunk stays within payload budget
          const firstChunk = await session.callTool("ui_asset_chunk", {
            part: 0,
          });
          expect(firstChunk.isError).not.toBe(true);
          const chunkMeta = firstChunk.structuredContent as {
            part: number;
            count: number;
            totalBytes: number;
            dataBase64: string;
          };
          expect(chunkMeta.part).toBe(0);
          expect(chunkMeta.count).toBeGreaterThan(0);
          const parts: Buffer[] = [Buffer.from(chunkMeta.dataBase64, "base64")];
          for (let part = 1; part < chunkMeta.count; part += 1) {
            const next = await session.callTool("ui_asset_chunk", { part });
            expect(next.isError).not.toBe(true);
            const payload = next.structuredContent as { dataBase64: string };
            parts.push(Buffer.from(payload.dataBase64, "base64"));
          }
          const fullHtml = Buffer.concat(parts).toString("utf8");
          expect(Buffer.byteLength(fullHtml, "utf8")).toBe(
            chunkMeta.totalBytes,
          );
          expect(fullHtml).toContain('<div id="web-app"></div>');

          const state = await session.callTool("session_state", {});
          expect(state.isError).not.toBe(true);
          expect(state.structuredContent).toMatchObject({
            model: {
              bundleCid: demoCid,
              descriptor: {
                version: 1,
                title: "Field counter",
                entry: "web/index.html",
              },
            },
            meta: { status: "open" },
          });

          await session.stop();
        } finally {
          await session.stop().catch(() => {});
        }
      } finally {
        await fixture.close();
      }
    },
  );
});
