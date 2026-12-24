import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { writeBundleCar } from "../../../scripts/lib/build-app-car.mjs";
import { kernelFixture } from "../../../test/mcp-fixture.js";
import {
  VIEWER_RESOURCE_URI,
  markdownBundleType,
  wikiBundleType,
} from "../src/server/app.js";
import { decodeUtf8Chunks } from "../src/shared/chunking.js";
import type { WikiModel, WikiPageContent } from "../src/shared/model.js";

const appCar = fileURLToPath(new URL("../dist/app.car", import.meta.url));

async function writeSingleMarkdownBundle(
  dir: string,
  markdown: string,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, ".bundle.yaml"),
    [
      "title: Single Markdown E2E",
      "description: Single-doc Markdown E2E fixture.",
      "entry: README.md",
      "type: .bundle-type.yaml",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(dir, ".bundle-type.yaml"),
    JSON.stringify(markdownBundleType, null, 2),
  );
  await writeFile(join(dir, "README.md"), markdown);
}

async function writeMultiPageWikiBundle(
  dir: string,
  largePageContent: string,
): Promise<void> {
  await mkdir(join(dir, "docs"), { recursive: true });
  await writeFile(
    join(dir, ".bundle.yaml"),
    [
      "title: Multi-Page Wiki E2E",
      "description: Multi-page Wiki E2E fixture.",
      "entry: wiki.yaml",
      "type: .bundle-type.yaml",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(dir, ".bundle-type.yaml"),
    JSON.stringify(wikiBundleType, null, 2),
  );
  await writeFile(
    join(dir, "wiki.yaml"),
    [
      "title: Release Wiki",
      "home: index.md",
      "nav:",
      "  - title: Overview",
      "    items:",
      "      - path: index.md",
      "        title: Home",
      "  - title: Docs",
      "    items:",
      "      - path: docs/large.md",
      "        title: Large Reference",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "index.md"),
    "# Release Wiki Home\n\nSee [Large Reference](docs/large.md#tail) for details.\n",
  );
  await writeFile(join(dir, "docs", "large.md"), largePageContent);
}

describe(
  "Wiki Viewer CAR over real ipab-kernel",
  { tags: ["release-e2e"] },
  () => {
    it(
      "opens a single-doc Markdown bundle, edits + checkpoints via save, enforces viewState/citations, and reassembles UI asset chunks",
      { timeout: 60_000 },
      async () => {
        const work = await mkdtemp(join(tmpdir(), "ipab-wiki-single-e2e-"));
        const fixture = await kernelFixture();
        try {
          const docDir = join(work, "single-doc");
          await writeSingleMarkdownBundle(
            docDir,
            "---\ntitle: Single Doc E2E\ntags: [release]\n---\n# Single Doc E2E\n\nInitial body.\n",
          );
          const docCar = join(work, "single-doc.car");
          await writeBundleCar(docDir, docCar);

          const appCid = await fixture.uploadCar(appCar);
          const docCid = await fixture.uploadCar(docCar);
          await fixture.approveApp(appCid);

          const session = await fixture.startMcpSession(appCid, [
            "--app-cid",
            appCid,
            docCid,
          ]);
          try {
            await session.initialize();

            // Verify Agent-only write visibility contract over real ipab-kernel:
            // update_page and save are model-only (denied to app/browser callers by IPAB host/bridge)
            const toolsList = (await session.request("tools/list", {})) as {
              tools: Array<{
                name: string;
                _meta?: { ui?: { visibility?: string[] } };
              }>;
            };
            const visibilityOf = (toolName: string) =>
              toolsList.tools.find((t) => t.name === toolName)?._meta?.ui
                ?.visibility;
            expect(visibilityOf("update_page")).toEqual(["model"]);
            expect(visibilityOf("save")).toEqual(["model"]);
            expect(visibilityOf("load_bundle")).toEqual(["model"]);
            expect(visibilityOf("set_citations")).toEqual(["model"]);
            expect(visibilityOf("session_state")).toContain("app");
            expect(visibilityOf("read_page")).toContain("app");
            expect(visibilityOf("search_wiki")).toContain("app");

            const stateRes = await session.callTool("session_state", {});
            expect(stateRes.isError).not.toBe(true);
            expect(
              Buffer.byteLength(JSON.stringify(stateRes), "utf8"),
            ).toBeLessThanOrEqual(65_536);
            const statePayload = stateRes.structuredContent as {
              model: WikiModel;
            };
            expect(statePayload.model.mode).toBe("single");
            expect(statePayload.model.home).toBe("README.md");
            expect(statePayload.model.dirty).toBe(false);

            const readRes = await session.callTool("read_page", {});
            expect(readRes.isError).not.toBe(true);
            expect(
              (readRes.structuredContent as WikiPageContent).bodyContent,
            ).toContain("Initial body.");

            const updateRes = await session.callTool("update_page", {
              path: "README.md",
              content: "# Single Doc E2E\n\nUpdated via real kernel.\n",
              expectedRevision: 0,
            });
            expect(updateRes.isError).not.toBe(true);

            // Stale expectedRevision rejected
            const conflictRes = await session.callTool("update_page", {
              path: "README.md",
              content: "# Conflict\n",
              expectedRevision: 0,
            });
            expect(conflictRes.isError).toBe(true);

            // Save produces a new checkpoint CID in real ipab-kernel
            const saveRes = await session.callTool("save", {});
            expect(saveRes.isError).not.toBe(true);
            const saved = saveRes.structuredContent as {
              status: string;
              bundleCid: string;
            };
            expect(saved.status).toBe("saved");
            expect(saved.bundleCid).not.toBe(docCid);

            // Saving again without edits returns unchanged
            const saveAgain = await session.callTool("save", {});
            expect(saveAgain.isError).not.toBe(true);
            expect(saveAgain.structuredContent).toMatchObject({
              status: "unchanged",
              bundleCid: saved.bundleCid,
            });

            // View state & citations round-trip
            const vsRes = await session.callTool("set_view_state", {
              state: {
                activePage: "README.md",
                sidebarOpen: false,
                tocOpen: true,
              },
            });
            expect(vsRes.isError).not.toBe(true);

            const citRes = await session.callTool("set_citations", {
              citations: [{ locator: "README.md#single-doc-e2e", ref: 1 }],
              panelOpen: true,
            });
            expect(citRes.isError).not.toBe(true);

            // UI resource shell < 64 KiB + chunked asset reassembly
            const view = await session.readResource(VIEWER_RESOURCE_URI);
            const viewHtml = view.contents[0]?.text ?? "";
            expect(viewHtml).toContain("<!doctype html>");
            expect(viewHtml).toContain('var TOOL = "ui_asset_chunk";');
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
            const parts: Buffer[] = [
              Buffer.from(chunkMeta.dataBase64, "base64"),
            ];
            for (let part = 1; part < chunkMeta.count; part += 1) {
              const next = await session.callTool("ui_asset_chunk", {
                part,
              });
              expect(next.isError).not.toBe(true);
              const payload = next.structuredContent as { dataBase64: string };
              parts.push(Buffer.from(payload.dataBase64, "base64"));
            }
            const fullHtml = Buffer.concat(parts).toString("utf8");
            expect(Buffer.byteLength(fullHtml, "utf8")).toBe(
              chunkMeta.totalBytes,
            );
            expect(fullHtml).toContain("<title>IPAB Wiki Viewer</title>");
            expect(fullHtml).toContain('<div id="root"></div>');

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
      "opens a multi-page Wiki with an >80 KiB page, stays under 65536 bytes via chunking, searches/navigates, and rejects oversized citations",
      { timeout: 60_000 },
      async () => {
        const work = await mkdtemp(join(tmpdir(), "ipab-wiki-multi-e2e-"));
        const fixture = await kernelFixture();
        try {
          const line =
            "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\n";
          const largePage = `# Large Reference\n\n${line.repeat(1400)}\n## Tail\nWIKI-LARGE-E2E-TAIL\n`;
          const wikiDir = join(work, "wiki");
          await writeMultiPageWikiBundle(wikiDir, largePage);
          const wikiCar = join(work, "wiki.car");
          await writeBundleCar(wikiDir, wikiCar);

          const appCid = await fixture.uploadCar(appCar);
          const wikiCid = await fixture.uploadCar(wikiCar);
          await fixture.approveApp(appCid);

          const session = await fixture.startMcpSession(appCid, [
            "--app-cid",
            appCid,
            wikiCid,
          ]);
          try {
            await session.initialize();

            const stateRes = await session.callTool("session_state", {});
            expect(stateRes.isError).not.toBe(true);
            expect(
              Buffer.byteLength(JSON.stringify(stateRes), "utf8"),
            ).toBeLessThanOrEqual(65_536);
            const statePayload = stateRes.structuredContent as {
              model: WikiModel;
            };
            expect(statePayload.model.mode).toBe("wiki");
            expect(statePayload.model.orderedPaths).toEqual([
              "index.md",
              "docs/large.md",
            ]);

            const readLarge = await session.callTool("read_page", {
              path: "docs/large.md",
            });
            expect(readLarge.isError).not.toBe(true);
            expect(
              Buffer.byteLength(JSON.stringify(readLarge), "utf8"),
            ).toBeLessThanOrEqual(65_536);
            const descriptor = readLarge.structuredContent as WikiPageContent;
            expect(descriptor.chunked).toBe(true);
            expect(descriptor.contentMeta?.count).toBeGreaterThan(1);

            const parts: string[] = [];
            for (
              let part = 0;
              part < (descriptor.contentMeta?.count ?? 0);
              part += 1
            ) {
              const chunk = await session.callTool("read_page_chunk", {
                path: "docs/large.md",
                part,
              });
              expect(chunk.isError).not.toBe(true);
              expect(
                Buffer.byteLength(JSON.stringify(chunk), "utf8"),
              ).toBeLessThanOrEqual(65_536);
              parts.push(
                (chunk.structuredContent as { dataBase64: string }).dataBase64,
              );
            }
            expect(decodeUtf8Chunks(parts)).toBe(largePage);

            const searchRes = await session.callTool("search_wiki", {
              query: "WIKI-LARGE-E2E-TAIL",
            });
            expect(searchRes.isError).not.toBe(true);
            expect(
              (searchRes.structuredContent as { hits: { path: string }[] })
                .hits[0]?.path,
            ).toBe("docs/large.md");

            const navRes = await session.callTool("navigate_page", {
              fromPath: "index.md",
              href: "docs/large.md#tail",
            });
            expect(navRes.isError).not.toBe(true);
            expect(navRes.structuredContent).toMatchObject({
              resolvedPath: "docs/large.md",
              fragment: "tail",
            });

            // Reject 33 KiB citation while keeping session_state readable
            const hugeCit = await session.callTool("set_citations", {
              citations: [
                {
                  locator: "index.md#release-wiki-home",
                  excerpt: "c".repeat(33 * 1024),
                },
              ],
            });
            expect(hugeCit.isError).toBe(true);

            const afterHuge = await session.callTool("session_state", {});
            expect(afterHuge.isError).not.toBe(true);
            expect(
              Buffer.byteLength(JSON.stringify(afterHuge), "utf8"),
            ).toBeLessThanOrEqual(65_536);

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
