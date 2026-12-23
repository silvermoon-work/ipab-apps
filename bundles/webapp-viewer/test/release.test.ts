import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { writeBundleCar } from "../../../scripts/lib/build-app-car.mjs";
import { kernelFixture } from "../../../test/mcp-fixture.js";
import { VIEW_URI } from "../src/server/app.js";
import {
  hasChunkedWebAppAssets,
  hydrateWebAppModel,
} from "../src/shared/chunking.js";
import type { WebAppModel } from "../src/shared/model.js";

const contentDir = fileURLToPath(new URL("../content", import.meta.url));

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

  it(
    "keeps session_state within 65536 bytes for an 80 KiB+ ASCII entry web app and reassembles chunks",
    { timeout: 60_000 },
    async () => {
      const work = await mkdtemp(join(tmpdir(), "ipab-webapp-large-e2e-"));
      const fixture = await kernelFixture();
      try {
        const pad = "<p>0123456789abcdefghijklmnopqrstuvwxyz</p>\n";
        const largeHtml = `<!doctype html><html><body>${pad.repeat(2100)}<footer id="tail">LARGE-WEBAPP-TAIL</footer></body></html>`;
        const bundleDir = join(work, "bundle");
        await cp(contentDir, bundleDir, { recursive: true });
        await writeFile(join(bundleDir, "web", "index.html"), largeHtml);
        const largeCarPath = join(work, "large-webapp.car");
        await writeBundleCar(bundleDir, largeCarPath);

        const appCid = await fixture.uploadCar(car("app"));
        const bundleCid = await fixture.uploadCar(largeCarPath);
        await fixture.approveApp(appCid);

        const session = await fixture.startMcpSession(appCid, [
          "--app-cid",
          appCid,
          bundleCid,
        ]);
        try {
          await session.initialize();

          const state = await session.callTool("session_state", {});
          expect(state.isError).not.toBe(true);
          expect(
            Buffer.byteLength(JSON.stringify(state), "utf8"),
          ).toBeLessThanOrEqual(65_536);

          const indexedModel = (
            state.structuredContent as { model: WebAppModel }
          ).model;
          expect(hasChunkedWebAppAssets(indexedModel)).toBe(true);

          const hydrated = await hydrateWebAppModel(
            indexedModel,
            async (path, part) => {
              const res = await session.callTool("read_asset_chunk", {
                path,
                part,
              });
              expect(res.isError).not.toBe(true);
              expect(
                Buffer.byteLength(JSON.stringify(res), "utf8"),
              ).toBeLessThanOrEqual(65_536);
              return res.structuredContent;
            },
          );

          const entry = hydrated.assets.find(
            (a) => a.path === "web/index.html",
          );
          expect(entry?.content).toBe(largeHtml);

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

  it(
    "rejects oversized 33 KiB set_citations before commit while preserving prior citations and readable session_state",
    { timeout: 60_000 },
    async () => {
      const work = await mkdtemp(join(tmpdir(), "ipab-webapp-budget-e2e-"));
      const fixture = await kernelFixture();
      try {
        const bundleDir = join(work, "bundle");
        await cp(contentDir, bundleDir, { recursive: true });
        const sampleCar = join(work, "sample-webapp.car");
        await writeBundleCar(bundleDir, sampleCar);

        const appCid = await fixture.uploadCar(car("app"));
        const targetCid = await fixture.uploadCar(sampleCar);
        await fixture.approveApp(appCid);

        const session = await fixture.startMcpSession(appCid, [
          "--app-cid",
          appCid,
          targetCid,
        ]);
        try {
          await session.initialize();

          const thirtyThreeKiB = "c".repeat(33 * 1024);
          const makeCitation = (excerpt: string) => ({
            locator: "web/index.html#main",
            label: "index.html",
            excerpt,
          });

          // Initial 33 KiB citation is rejected and citations stays null
          const firstRejected = await session.callTool("set_citations", {
            citations: [makeCitation(thirtyThreeKiB)],
          });
          expect(firstRejected.isError).toBe(true);

          const afterFirst = await session.callTool("session_state", {});
          expect(afterFirst.isError).not.toBe(true);
          expect(
            Buffer.byteLength(JSON.stringify(afterFirst), "utf8"),
          ).toBeLessThanOrEqual(65_536);
          expect(afterFirst.structuredContent).toMatchObject({
            meta: { citations: null },
          });

          // Valid citation succeeds (seq 1)
          const validCit = await session.callTool("set_citations", {
            citations: [makeCitation("valid short excerpt")],
          });
          expect(validCit.isError).not.toBe(true);
          expect(validCit.structuredContent).toMatchObject({
            citations: { seq: 1 },
          });

          // Subsequent 33 KiB citation is rejected and prior citations & seq (1) remain unchanged
          const secondRejected = await session.callTool("set_citations", {
            citations: [makeCitation(thirtyThreeKiB)],
          });
          expect(secondRejected.isError).toBe(true);

          const afterSecond = await session.callTool("session_state", {});
          expect(afterSecond.isError).not.toBe(true);
          expect(
            Buffer.byteLength(JSON.stringify(afterSecond), "utf8"),
          ).toBeLessThanOrEqual(65_536);
          expect(afterSecond.structuredContent).toMatchObject({
            meta: {
              citations: {
                seq: 1,
                citations: [
                  {
                    locator: "web/index.html#main",
                    excerpt: "valid short excerpt",
                  },
                ],
              },
            },
          });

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
});
