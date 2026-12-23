import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { writeBundleCar } from "../../../scripts/lib/build-app-car.mjs";
import { kernelFixture } from "../../../test/mcp-fixture.js";
import { VIEWER_RESOURCE_URI } from "../src/server/app.js";

const appCar = fileURLToPath(new URL("../dist/app.car", import.meta.url));
const fixtureDir = fileURLToPath(new URL("./fixtures/node", import.meta.url));

describe(
  "Template Viewer CAR over real ipab-kernel",
  { tags: ["release-e2e"] },
  () => {
    it(
      "imports template fixture and app CARs, opens read-only viewer session, serves MCP tools/UI within payload budget, and stops cleanly",
      { timeout: 60_000 },
      async () => {
        const work = await mkdtemp(join(tmpdir(), "ipab-template-e2e-"));
        const fixture = await kernelFixture();
        try {
          const templateCar = join(work, "template.car");
          await writeBundleCar(fixtureDir, templateCar);

          const appCid = await fixture.uploadCar(appCar);
          const templateCid = await fixture.uploadCar(templateCar);
          await fixture.approveApp(appCid);

          const session = await fixture.startMcpSession(appCid, [
            "--app-cid",
            appCid,
            templateCid,
          ]);
          try {
            await session.initialize();

            const shown = await session.callTool("show_template", {});
            expect(shown.isError).not.toBe(true);
            expect(shown.structuredContent).toMatchObject({
              bundleCid: templateCid,
              readOnly: true,
            });

            const read = await session.callTool("read_template", {});
            expect(read.isError).not.toBe(true);
            expect(read.structuredContent).toMatchObject({
              model: { cid: templateCid },
            });

            const view = await session.readResource(VIEWER_RESOURCE_URI);
            const viewHtml = view.contents[0]?.text ?? "";
            expect(viewHtml).toContain("<!doctype html>");
            expect(Buffer.byteLength(viewHtml, "utf8")).toBeLessThan(65_536);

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
            const parts: Buffer[] = [
              Buffer.from(chunkMeta.dataBase64, "base64"),
            ];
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
            expect(fullHtml).toContain('<div id="ipab-mcp-viewer"></div>');

            await session.stop();
          } finally {
            await session.stop().catch(() => {});
          }
        } finally {
          await fixture.close();
          await rm(work, { recursive: true, force: true });
        }
      },
    );
  },
);
