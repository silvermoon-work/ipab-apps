// @vitest-environment jsdom
import { createViewerMcpServer, createViewerSession } from "@ipab/viewer-sdk";
import { describe, expect, it, vi } from "vitest";
import { createWebAppViewer } from "../src/server/app.js";
import {
  measureSessionStateModelBytes,
  WebAppContentStore,
} from "../src/server/chunk-store.js";
import {
  encodeBytesToBase64,
  hasChunkedWebAppAssets,
  hydrateWebAppModel,
  sha256Hex,
} from "../src/shared/chunking.js";
import type { WebAppModel } from "../src/shared/model.js";
import { mountWebAppView } from "../src/web/view.js";
import { CID, makeBundle } from "./fixtures.js";

const MCP_PAYLOAD_BUDGET_BYTES = 65_536;

function makeLargeHtml(minBytes: number): string {
  const marker = "END-OF-80KIB-ENTRY-MARKER";
  const prefix =
    "<!doctype html><html><head><title>Large App</title></head><body><main>";
  const suffix = `</main><footer id="tail">${marker}</footer></body></html>`;
  const padUnit = "<p>0123456789abcdefghijklmnopqrstuvwxyz</p>\n";
  const repeats = Math.ceil(
    (minBytes - prefix.length - suffix.length) / padUnit.length,
  );
  return `${prefix}${padUnit.repeat(Math.max(1, repeats))}${suffix}`;
}

describe(
  "webapp-viewer document chunking and integrity",
  { tags: ["unit"] },
  () => {
    it("keeps session_state and read_asset_chunk within 65536 bytes for an 80 KiB ASCII entry and reassembles byte-for-byte", async () => {
      const largeHtml = makeLargeHtml(84 * 1024);
      expect(Buffer.byteLength(largeHtml, "utf8")).toBeGreaterThan(80 * 1024);

      const binaryBytes = new Uint8Array(32 * 1024);
      for (let i = 0; i < binaryBytes.length; i += 1) {
        binaryBytes[i] = (i * 31) & 0xff;
      }

      const bundle = await makeBundle({
        "web/index.html": largeHtml,
        "web/assets/logo.png": binaryBytes,
      });
      const loader = {
        open: (cid: string) => Promise.resolve({ ...bundle, cid }),
      };
      const store = new WebAppContentStore();
      const viewer = createWebAppViewer(undefined, store);
      const session = await createViewerSession({
        viewer,
        bundleCid: CID,
        loader,
      });
      const server = createViewerMcpServer(viewer, session);

      try {
        const state = session.state();
        expect(hasChunkedWebAppAssets(state.model)).toBe(true);
        expect(store.size).toBeGreaterThan(0);

        // Verify full session_state payload (double-encoded like viewer-sdk) stays under 65536 bytes
        const sessionStatePayload = {
          meta: state.meta,
          model: state.model,
        };
        const sessionStateFrame = JSON.stringify({
          content: [
            { type: "text", text: JSON.stringify(sessionStatePayload) },
          ],
          structuredContent: sessionStatePayload,
        });
        expect(
          Buffer.byteLength(sessionStateFrame, "utf8"),
        ).toBeLessThanOrEqual(MCP_PAYLOAD_BUDGET_BYTES);

        // Reassemble via read_asset_chunk query
        const readChunkQuery = viewer.queries!.read_asset_chunk!;
        const hydrated = await hydrateWebAppModel(
          state.model,
          async (path, part) => {
            const result = await readChunkQuery.execute(
              state.model,
              { path, part },
              {
                sessionId: "test-session",
                revision: state.meta.revision,
                signal: new AbortController().signal,
              },
            );
            const frameBytes = Buffer.byteLength(
              JSON.stringify(result),
              "utf8",
            );
            expect(frameBytes).toBeLessThanOrEqual(MCP_PAYLOAD_BUDGET_BYTES);
            return result.structuredContent;
          },
        );

        expect(hasChunkedWebAppAssets(hydrated)).toBe(false);
        const entry = hydrated.assets.find((a) => a.path === "web/index.html");
        expect(entry?.content).toBe(largeHtml);
        const bin = hydrated.assets.find(
          (a) => a.path === "web/assets/logo.png",
        );
        expect(bin?.encoding).toBe("base64");
        expect(bin?.content).toBe(encodeBytesToBase64(binaryBytes));
      } finally {
        store.clear();
        await session.close();
        await server.close();
      }
    });

    it("rejects tampered chunk SHA-256, wrong byte lengths, metadata mismatches, and missing chunk metadata", async () => {
      const html = makeLargeHtml(82 * 1024);
      const store = new WebAppContentStore();
      const baseModel: WebAppModel = {
        bundleCid: "bafy-test-cid",
        descriptor: { version: 1, title: "Large", entry: "index.html" },
        totalBytes: Buffer.byteLength(html, "utf8"),
        assets: [
          {
            path: "index.html",
            mimeType: "text/html",
            encoding: "utf8",
            content: html,
            sizeBytes: Buffer.byteLength(html, "utf8"),
          },
        ],
      };
      const indexed = store.indexModel(baseModel);
      expect(hasChunkedWebAppAssets(indexed)).toBe(true);

      // Tampered chunk bytes -> SHA-256 mismatch
      await expect(
        hydrateWebAppModel(indexed, (path, part) => {
          const chunk = store.readChunk("bafy-test-cid", path, part);
          if (part === 0) {
            const corrupted = Buffer.from(chunk.dataBase64, "base64");
            corrupted[0] = (corrupted[0]! ^ 0xff) & 0xff;
            return Promise.resolve({
              ...chunk,
              dataBase64: corrupted.toString("base64"),
            });
          }
          return Promise.resolve(chunk);
        }),
      ).rejects.toThrow(/SHA-256 mismatch/);

      // Truncated chunk bytes -> length mismatch
      await expect(
        hydrateWebAppModel(indexed, (path, part) => {
          const chunk = store.readChunk("bafy-test-cid", path, part);
          if (part === 0) {
            const shorter = Buffer.from(chunk.dataBase64, "base64").subarray(
              0,
              16,
            );
            return Promise.resolve({
              ...chunk,
              dataBase64: shorter.toString("base64"),
            });
          }
          return Promise.resolve(chunk);
        }),
      ).rejects.toThrow(/reassembled \d+ bytes, expected/);

      // Metadata mismatch (wrong bundleCid)
      await expect(
        hydrateWebAppModel(indexed, (path, part) => {
          const chunk = store.readChunk("bafy-test-cid", path, part);
          return Promise.resolve({ ...chunk, bundleCid: "bafy-wrong" });
        }),
      ).rejects.toThrow(/metadata mismatch/);

      // Missing chunkCount / contentSha256
      const broken: WebAppModel = {
        ...indexed,
        assets: [{ ...indexed.assets[0]!, chunkCount: undefined }],
      };
      await expect(
        hydrateWebAppModel(broken, () =>
          Promise.reject(new Error("should not fetch")),
        ),
      ).rejects.toThrow(/missing chunkCount or contentSha256/);
    });

    it("enforces path/part bounds, bundleCid isolation, clear(), and unpageable index budget", () => {
      const html = makeLargeHtml(82 * 1024);
      const store = new WebAppContentStore();
      const model: WebAppModel = {
        bundleCid: "bafy-a",
        descriptor: { version: 1, title: "Large", entry: "index.html" },
        totalBytes: Buffer.byteLength(html, "utf8"),
        assets: [
          {
            path: "index.html",
            mimeType: "text/html",
            encoding: "utf8",
            content: html,
            sizeBytes: Buffer.byteLength(html, "utf8"),
          },
        ],
      };
      store.indexModel(model);

      expect(() => store.readChunk("bafy-other", "index.html", 0)).toThrow(
        /No indexed Web App assets available/,
      );
      expect(() => store.readChunk("bafy-a", "missing.html", 0)).toThrow(
        /Web App asset chunk not found/,
      );
      expect(() => store.readChunk("bafy-a", "index.html", -1)).toThrow(
        RangeError,
      );
      expect(() => store.readChunk("bafy-a", "index.html", 999)).toThrow(
        RangeError,
      );

      // Session remains usable after invalid queries
      const validChunk = store.readChunk("bafy-a", "index.html", 0);
      expect(validChunk.part).toBe(0);
      expect(validChunk.sha256).toBe(sha256Hex(Buffer.from(html, "utf8")));

      store.clear();
      expect(store.size).toBe(0);
      expect(() => store.readChunk("bafy-a", "index.html", 0)).toThrow(
        /No indexed Web App assets available/,
      );

      // Unpageable index (budget too small even after offloading all contents)
      expect(() => store.indexModel(model, 64)).toThrow(/payload budget/);
      expect(store.size).toBe(0);
      expect(measureSessionStateModelBytes(model)).toBeGreaterThan(65_536);
    });

    it("hydrates chunked assets in mountWebAppView and displays error on chunk failure", async () => {
      const html = makeLargeHtml(82 * 1024);
      const store = new WebAppContentStore();
      const fullModel: WebAppModel = {
        bundleCid: "bafy-view",
        descriptor: { version: 1, title: "Large View", entry: "index.html" },
        totalBytes: Buffer.byteLength(html, "utf8"),
        assets: [
          {
            path: "index.html",
            mimeType: "text/html",
            encoding: "utf8",
            content: html,
            sizeBytes: Buffer.byteLength(html, "utf8"),
          },
        ],
      };
      const indexed = store.indexModel(fullModel);
      const container = document.createElement("div");

      const query = vi.fn((name: string, input: unknown) => {
        expect(name).toBe("read_asset_chunk");
        const { path, part } = input as { path: string; part: number };
        return Promise.resolve({
          content: [],
          structuredContent: store.readChunk("bafy-view", path, part),
        });
      });

      const dispose = mountWebAppView(container, {
        current: {
          meta: {
            bundle: { cid: "bafy-view" },
            revision: 1,
            writable: false,
            dirty: false,
            viewState: {},
          },
          model: indexed,
          citations: [],
        },
        hostContext: { theme: "light" },
        subscribe: () => () => {},
        subscribeHostContext: () => () => {},
        query,
      } as never);

      await vi.waitFor(() => {
        const iframe = container.querySelector("iframe");
        expect(iframe?.getAttribute("srcdoc")).toContain(
          "END-OF-80KIB-ENTRY-MARKER",
        );
      });
      expect(query).toHaveBeenCalled();
      if (typeof dispose === "function") dispose();

      // Error handling when chunk fetch fails
      const errContainer = document.createElement("div");
      const disposeErr = mountWebAppView(errContainer, {
        current: {
          meta: {
            bundle: { cid: "bafy-view" },
            revision: 1,
            writable: false,
            dirty: false,
            viewState: {},
          },
          model: indexed,
          citations: [],
        },
        hostContext: { theme: "light" },
        subscribe: () => () => {},
        subscribeHostContext: () => () => {},
        query: vi.fn(() => Promise.reject(new Error("chunk transport failed"))),
      } as never);

      await vi.waitFor(() => {
        expect(errContainer.textContent).toContain("chunk transport failed");
      });
      if (typeof disposeErr === "function") disposeErr();
    });
  },
);
