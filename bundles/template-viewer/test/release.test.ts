import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { writeBundleCar } from "../../../scripts/lib/build-app-car.mjs";
import { kernelFixture } from "../../../test/mcp-fixture.js";
import { VIEWER_RESOURCE_URI } from "../src/server/app.js";
import {
  hasChunkedTemplateFiles,
  hydrateTemplateModel,
} from "../src/shared/chunking.js";
import type { TemplateBundleViewData } from "../src/shared/model.js";

const appCar = fileURLToPath(new URL("../dist/app.car", import.meta.url));
const fixtureDir = fileURLToPath(new URL("./fixtures/node", import.meta.url));

describe(
  "Template Viewer CAR over real ipab-kernel",
  { tags: ["release-e2e"] },
  () => {
    it(
      "imports template fixture and app CARs, exercises view state and citations, serves MCP tools/UI within payload budget, and stops cleanly",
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

            // View state read/write round-trip
            const initialViewState = await session.callTool(
              "get_view_state",
              {},
            );
            expect(initialViewState.isError).not.toBe(true);
            expect(initialViewState.structuredContent).toMatchObject({
              viewStateSeq: 0,
            });
            const initialState = (
              initialViewState.structuredContent as {
                viewState: {
                  inputs: Record<string, string>;
                  selectedPath: string;
                  viewMode: string;
                  shell: string;
                  targetDir: string;
                };
              }
            ).viewState;

            const updatedState = {
              inputs: { ...initialState.inputs, name: "e2e-template-app" },
              selectedPath: initialState.selectedPath,
              viewMode: "split",
              shell: "posix",
              targetDir: "./generated",
            };
            const setRes = await session.callTool("set_view_state", {
              state: updatedState,
            });
            expect(setRes.isError).not.toBe(true);

            const afterViewState = await session.callTool("get_view_state", {});
            expect(afterViewState.isError).not.toBe(true);
            expect(afterViewState.structuredContent).toMatchObject({
              viewStateSeq: 1,
              viewState: updatedState,
            });

            // Reject non-existent selectedPath before commit
            const invalidPathRes = await session.callTool("set_view_state", {
              state: {
                ...updatedState,
                selectedPath: "does/not/exist.txt",
              },
            });
            expect(invalidPathRes.isError).toBe(true);

            // Reject 40 KiB ASCII input (request < 65,536 bytes, but full serialized
            // MCP response with duplicated text + structuredContent would exceed 65,536)
            const oversizedName = "a".repeat(40 * 1024);
            const oversizedRes = await session.callTool("set_view_state", {
              state: {
                ...updatedState,
                inputs: { ...updatedState.inputs, name: oversizedName },
              },
            });
            expect(oversizedRes.isError).toBe(true);

            // Verify previous viewState and viewStateSeq remain intact and readable
            const afterRejectedViewState = await session.callTool(
              "get_view_state",
              {},
            );
            expect(afterRejectedViewState.isError).not.toBe(true);
            expect(afterRejectedViewState.structuredContent).toMatchObject({
              viewStateSeq: 1,
              viewState: updatedState,
            });

            // Citations directive round-trip
            const directive = {
              citations: [
                { locator: "template:overview", ref: 1 },
                { locator: "parameter:name", ref: 2 },
              ],
              panelOpen: true,
              picking: false,
              focus: 1,
              scroll: false,
            };
            const cited = await session.callTool("set_citations", directive);
            expect(cited.isError).not.toBe(true);

            const sessionState = await session.callTool("session_state", {});
            expect(sessionState.isError).not.toBe(true);
            expect(sessionState.structuredContent).toMatchObject({
              meta: {
                viewStateSeq: 1,
                viewState: updatedState,
                citations: { seq: 1, ...directive },
              },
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

    it(
      "keeps session_state and read_template within 65536 bytes for an 80 KiB+ template and reassembles chunks",
      { timeout: 60_000 },
      async () => {
        const work = await mkdtemp(join(tmpdir(), "ipab-template-large-e2e-"));
        const fixture = await kernelFixture();
        try {
          const line =
            "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\n";
          const largeReadme = `# {{ name }}\n${line.repeat(1400)}\nLARGE-E2E-TAIL\n`;
          const bundleDir = join(work, "bundle");
          await cp(fixtureDir, bundleDir, { recursive: true });
          await writeFile(
            join(bundleDir, "project", "README.md.liquid"),
            largeReadme,
          );
          const largeCarPath = join(work, "large-template.car");
          await writeBundleCar(bundleDir, largeCarPath);

          const appCid = await fixture.uploadCar(appCar);
          const templateCid = await fixture.uploadCar(largeCarPath);
          await fixture.approveApp(appCid);

          const session = await fixture.startMcpSession(appCid, [
            "--app-cid",
            appCid,
            templateCid,
          ]);
          try {
            await session.initialize();

            const state = await session.callTool("session_state", {});
            expect(state.isError).not.toBe(true);
            expect(
              Buffer.byteLength(JSON.stringify(state), "utf8"),
            ).toBeLessThanOrEqual(65_536);

            const read = await session.callTool("read_template", {});
            expect(read.isError).not.toBe(true);
            expect(
              Buffer.byteLength(JSON.stringify(read), "utf8"),
            ).toBeLessThanOrEqual(65_536);

            const indexedModel = (
              state.structuredContent as { model: TemplateBundleViewData }
            ).model;
            expect(hasChunkedTemplateFiles(indexedModel)).toBe(true);

            const hydrated = await hydrateTemplateModel(
              indexedModel,
              async (path, part) => {
                const res = await session.callTool("read_template_chunk", {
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

            const readme = hydrated.files.find(
              (file) => file.sourcePath === "project/README.md.liquid",
            );
            expect(readme?.content).toBe(largeReadme);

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
      "rejects combined 16 KiB citations + 16 KiB viewState in both orders and 33 KiB citations while keeping session_state readable",
      { timeout: 60_000 },
      async () => {
        const work = await mkdtemp(join(tmpdir(), "ipab-template-budget-e2e-"));
        const fixture = await kernelFixture();
        try {
          const sampleCar = join(work, "sample-template.car");
          await writeBundleCar(fixtureDir, sampleCar);

          const appCid = await fixture.uploadCar(appCar);
          const templateCid = await fixture.uploadCar(sampleCar);
          await fixture.approveApp(appCid);

          const sixteenKiB = "a".repeat(16 * 1024);
          const thirtyThreeKiB = "c".repeat(33 * 1024);
          const makeCitation = (excerpt: string) => ({
            locator: "src/main.ts#L1",
            label: "src/main.ts",
            excerpt,
          });
          const makeViewState = (name: string) => ({
            inputs: { name, description: "" },
            selectedPath: "src/main.ts",
            viewMode: "rendered" as const,
            shell: "posix" as const,
            targetDir: "./out",
          });

          // Session 1: 33 KiB citation rejected; then 16 KiB citation -> 16 KiB viewState rejected
          const sessionA = await fixture.startMcpSession(appCid, [
            "--app-cid",
            appCid,
            templateCid,
          ]);
          try {
            await sessionA.initialize();

            const hugeCit = await sessionA.callTool("set_citations", {
              citations: [makeCitation(thirtyThreeKiB)],
            });
            expect(hugeCit.isError).toBe(true);

            const cit16 = await sessionA.callTool("set_citations", {
              citations: [makeCitation(sixteenKiB)],
            });
            expect(cit16.isError).not.toBe(true);
            expect(cit16.structuredContent).toMatchObject({
              citations: { seq: 1 },
            });

            const vs16 = await sessionA.callTool("set_view_state", {
              state: makeViewState(sixteenKiB),
            });
            expect(vs16.isError).toBe(true);
            const vs16Err =
              (vs16.content as { text?: string }[])[0]?.text ?? "";
            expect(vs16Err).toContain("budget");
            expect(Buffer.byteLength(vs16Err, "utf8")).toBeLessThan(512);

            const readbackA = await sessionA.callTool("session_state", {});
            expect(readbackA.isError).not.toBe(true);
            expect(
              Buffer.byteLength(JSON.stringify(readbackA), "utf8"),
            ).toBeLessThanOrEqual(65_536);
            expect(readbackA.structuredContent).toMatchObject({
              meta: {
                viewStateSeq: 0,
                citations: { seq: 1 },
              },
            });

            await sessionA.stop();
          } finally {
            await sessionA.stop().catch(() => {});
          }

          // Session 2 (reverse order): 16 KiB viewState -> 16 KiB citation rejected
          const sessionB = await fixture.startMcpSession(appCid, [
            "--app-cid",
            appCid,
            templateCid,
          ]);
          try {
            await sessionB.initialize();

            const vs16 = await sessionB.callTool("set_view_state", {
              state: makeViewState(sixteenKiB),
            });
            expect(vs16.isError).not.toBe(true);
            expect(vs16.structuredContent).toMatchObject({ viewStateSeq: 1 });

            const cit16 = await sessionB.callTool("set_citations", {
              citations: [makeCitation(sixteenKiB)],
            });
            expect(cit16.isError).toBe(true);
            const cit16Err =
              (cit16.content as { text?: string }[])[0]?.text ?? "";
            expect(cit16Err).toContain("budget");
            expect(Buffer.byteLength(cit16Err, "utf8")).toBeLessThan(512);

            const readbackB = await sessionB.callTool("session_state", {});
            expect(readbackB.isError).not.toBe(true);
            expect(
              Buffer.byteLength(JSON.stringify(readbackB), "utf8"),
            ).toBeLessThanOrEqual(65_536);
            expect(readbackB.structuredContent).toMatchObject({
              meta: {
                viewStateSeq: 1,
                citations: null,
              },
            });

            await sessionB.stop();
          } finally {
            await sessionB.stop().catch(() => {});
          }
        } finally {
          await fixture.close();
          await rm(work, { recursive: true, force: true });
        }
      },
    );
  },
);
