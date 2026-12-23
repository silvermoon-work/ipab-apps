// @vitest-environment jsdom
import {
  createViewerMcpServer,
  createViewerSession,
  type ViewerBundleReader,
} from "@ipab/viewer-sdk";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTemplateViewer, templateBundleType } from "../src/server/app.js";
import {
  measureSessionStateModelBytes,
  TemplateContentStore,
} from "../src/server/chunk-store.js";
import {
  encodeBytesToBase64,
  hasChunkedTemplateFiles,
  hydrateTemplateModel,
  sha256Hex,
} from "../src/shared/chunking.js";
import {
  canonicalTemplateSchemaCid,
  type TemplateBundleViewData,
  type TemplateDefinition,
} from "../src/shared/model.js";
import { McpTemplateApp } from "../src/web/mcp-view.js";

const MCP_PAYLOAD_BUDGET_BYTES = 65_536;
const SAMPLE_CID =
  "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

const BASE_TEMPLATE_YAML = [
  "version: 1",
  "root: project",
  "render:",
  "  suffix: .liquid",
  "parameters:",
  "  name:",
  "    type: string",
  "    required: true",
  "  description:",
  "    type: string",
  '    default: ""',
  "  appName:",
  "    type: string",
  '    default: "Demo"',
  "",
].join("\n");

const SAMPLE_DEFINITION: TemplateDefinition = {
  version: 1,
  root: "project",
  render: { suffix: ".liquid" },
  parameters: {
    appName: { type: "string", default: "Demo" },
  },
};

function streamOf(bytes: Uint8Array | string): ReadableStream<Uint8Array> {
  const data =
    typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

function makeBundle(
  files: Record<string, Uint8Array | string>,
): ViewerBundleReader {
  const allFiles: Record<string, Uint8Array | string> = {
    "template.yaml": BASE_TEMPLATE_YAML,
    ...files,
  };
  return {
    cid: SAMPLE_CID,
    typeCid: canonicalTemplateSchemaCid,
    type: structuredClone(templateBundleType),
    manifest: {
      title: "Large Template",
      description: "Test template",
      entry: "template.yaml",
      type: ".bundle-type.yaml",
    },
    files: Object.keys(allFiles),
    readFile(path) {
      const content = allFiles[path];
      if (content === undefined) {
        return Promise.reject(new Error(`Missing file: ${path}`));
      }
      return Promise.resolve(streamOf(content));
    },
  };
}

function makeLargeTemplateFile(minBytes: number): string {
  const header = "# {{ appName }}\n";
  const line =
    "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\n";
  const footer = "\nEND-OF-LARGE-TEMPLATE-MARKER\n";
  const repeats = Math.ceil(
    (minBytes - header.length - footer.length) / line.length,
  );
  return `${header}${line.repeat(Math.max(1, repeats))}${footer}`;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe(
  "template-viewer document chunking and integrity",
  { tags: ["unit"] },
  () => {
    it("keeps session_state, show_template, read_template, and read_template_chunk within 65536 bytes for an 80 KiB+ template and reassembles byte-for-byte", async () => {
      const largeReadme = makeLargeTemplateFile(88 * 1024);
      expect(Buffer.byteLength(largeReadme, "utf8")).toBeGreaterThan(80 * 1024);
      const binaryAsset = new Uint8Array(28 * 1024);
      for (let i = 0; i < binaryAsset.length; i += 1) {
        binaryAsset[i] = (i * 17) & 0xff;
      }

      const bundle = makeBundle({
        "project/README.md.liquid": largeReadme,
        "project/assets/logo.bin": binaryAsset,
      });
      const loader = {
        open: (cid: string) => Promise.resolve({ ...bundle, cid }),
      };
      const store = new TemplateContentStore();
      const viewer = createTemplateViewer(undefined, store);
      const session = await createViewerSession({
        viewer,
        bundleCid: SAMPLE_CID,
        loader,
      });
      const server = createViewerMcpServer(viewer, session);

      try {
        const state = session.state();
        expect(hasChunkedTemplateFiles(state.model)).toBe(true);
        expect(store.size).toBeGreaterThan(0);

        // session_state double-encoded frame budget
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

        const queryCtx = {
          sessionId: "test-session",
          revision: state.meta.revision,
          signal: new AbortController().signal,
        };

        // show_template frame budget
        const showRes = await viewer.queries!.show_template!.execute(
          state.model,
          {},
          queryCtx,
        );
        expect(
          Buffer.byteLength(JSON.stringify(showRes), "utf8"),
        ).toBeLessThanOrEqual(MCP_PAYLOAD_BUDGET_BYTES);

        // read_template frame budget
        const readRes = await viewer.queries!.read_template!.execute(
          state.model,
          {},
          queryCtx,
        );
        expect(
          Buffer.byteLength(JSON.stringify(readRes), "utf8"),
        ).toBeLessThanOrEqual(MCP_PAYLOAD_BUDGET_BYTES);

        // Reassemble via read_template_chunk
        const readChunkQuery = viewer.queries!.read_template_chunk!;
        const hydrated = await hydrateTemplateModel(
          state.model,
          async (path, part) => {
            const result = await readChunkQuery.execute(
              state.model,
              { path, part },
              queryCtx,
            );
            expect(
              Buffer.byteLength(JSON.stringify(result), "utf8"),
            ).toBeLessThanOrEqual(MCP_PAYLOAD_BUDGET_BYTES);
            return result.structuredContent;
          },
        );

        expect(hasChunkedTemplateFiles(hydrated)).toBe(false);
        const readme = hydrated.files.find(
          (f) => f.sourcePath === "project/README.md.liquid",
        );
        expect(readme?.content).toBe(largeReadme);
        const bin = hydrated.files.find(
          (f) => f.sourcePath === "project/assets/logo.bin",
        );
        expect(bin?.encoding).toBe("base64");
        expect(bin?.content).toBe(encodeBytesToBase64(binaryAsset));
      } finally {
        store.clear();
        await session.close();
        await server.close();
      }
    });

    it("rejects tampered SHA-256, wrong byte lengths, metadata mismatches, and invalid queries", async () => {
      const largeReadme = makeLargeTemplateFile(84 * 1024);
      const store = new TemplateContentStore();
      const baseModel: TemplateBundleViewData = {
        mode: "cid",
        cid: "bafy-tpl-1",
        title: "Large Template",
        description: "Test template",
        entry: "template.yaml",
        schemaCid: canonicalTemplateSchemaCid,
        sourceLabel: "ipfs://bafy-tpl-1",
        definition: SAMPLE_DEFINITION,
        totalBytes: Buffer.byteLength(largeReadme, "utf8"),
        truncatedCount: 0,
        files: [
          {
            sourcePath: "README.md.liquid",
            outputPath: "README.md",
            isLiquid: true,
            encoding: "utf8",
            content: largeReadme,
            sizeBytes: Buffer.byteLength(largeReadme, "utf8"),
            truncated: false,
          },
        ],
      };

      expect(measureSessionStateModelBytes(baseModel)).toBeGreaterThan(
        MCP_PAYLOAD_BUDGET_BYTES,
      );
      const indexed = store.indexModel(baseModel);
      expect(hasChunkedTemplateFiles(indexed)).toBe(true);

      // Tampered chunk -> SHA-256 mismatch
      await expect(
        hydrateTemplateModel(indexed, (path, part) => {
          const chunk = store.readChunk("bafy-tpl-1", path, part);
          if (part === 0) {
            const buf = Buffer.from(chunk.dataBase64, "base64");
            buf[0] = (buf[0]! ^ 0xff) & 0xff;
            return Promise.resolve({
              ...chunk,
              dataBase64: buf.toString("base64"),
            });
          }
          return Promise.resolve(chunk);
        }),
      ).rejects.toThrow(/SHA-256 mismatch/);

      // Truncated chunk -> byte length mismatch
      await expect(
        hydrateTemplateModel(indexed, (path, part) => {
          const chunk = store.readChunk("bafy-tpl-1", path, part);
          if (part === 0) {
            const buf = Buffer.from(chunk.dataBase64, "base64").subarray(0, 12);
            return Promise.resolve({
              ...chunk,
              dataBase64: buf.toString("base64"),
            });
          }
          return Promise.resolve(chunk);
        }),
      ).rejects.toThrow(/reassembled \d+ bytes, expected/);

      // Metadata mismatch
      await expect(
        hydrateTemplateModel(indexed, (path, part) => {
          const chunk = store.readChunk("bafy-tpl-1", path, part);
          return Promise.resolve({ ...chunk, bundleCid: "bafy-other" });
        }),
      ).rejects.toThrow(/metadata mismatch/);

      // Oversized chunk bytes -> exceeds declared sizeBytes
      await expect(
        hydrateTemplateModel(indexed, (path, part) => {
          const chunk = store.readChunk("bafy-tpl-1", path, part);
          if (part === 0) {
            const huge = Buffer.alloc(chunk.totalBytes + 16, 0x41);
            return Promise.resolve({
              ...chunk,
              dataBase64: huge.toString("base64"),
            });
          }
          return Promise.resolve(chunk);
        }),
      ).rejects.toThrow(/exceed declared sizeBytes/);

      // Missing chunkCount / contentSha256 on chunked file
      await expect(
        hydrateTemplateModel(
          {
            ...indexed,
            files: indexed.files.map((f) => {
              const copy = { ...f };
              delete copy.chunkCount;
              return copy;
            }),
          },
          () => Promise.reject(new Error("should not fetch")),
        ),
      ).rejects.toThrow(/missing chunkCount or contentSha256/);

      // Already hydrated model is returned as-is
      const smallModel: TemplateBundleViewData = {
        ...baseModel,
        files: [
          {
            sourcePath: "small.txt",
            outputPath: "small.txt",
            isLiquid: false,
            encoding: "utf8",
            content: "hi",
            sizeBytes: 2,
            truncated: false,
          },
        ],
      };
      expect(
        await hydrateTemplateModel(smallModel, () =>
          Promise.reject(new Error("should not fetch")),
        ),
      ).toBe(smallModel);

      // Store lookup and index-budget error paths
      expect(() =>
        store.readChunk("bafy-tpl-1", "README.md.liquid", 999),
      ).toThrow(/out of range/);
      expect(() => store.readChunk("bafy-tpl-1", "missing.txt", 0)).toThrow(
        /not found/,
      );
      expect(() =>
        store.readChunk("bafy-wrong", "README.md.liquid", 0),
      ).toThrow(/No indexed template files/);
      const tinyStore = new TemplateContentStore();
      expect(() => tinyStore.indexModel(baseModel, 32)).toThrow(
        /exceeds MCP Apps payload budget/,
      );

      // Bounds & bundleCid isolation
      expect(() =>
        store.readChunk("bafy-other", "README.md.liquid", 0),
      ).toThrow(/No indexed template files/);
      expect(() => store.readChunk("bafy-tpl-1", "unknown.txt", 0)).toThrow(
        /chunk not found/,
      );
      expect(() =>
        store.readChunk("bafy-tpl-1", "README.md.liquid", -1),
      ).toThrow(RangeError);
      expect(() =>
        store.readChunk("bafy-tpl-1", "README.md.liquid", 99),
      ).toThrow(RangeError);

      // Valid chunk still works after errors
      const chunk0 = store.readChunk("bafy-tpl-1", "README.md.liquid", 0);
      expect(chunk0.sha256).toBe(sha256Hex(Buffer.from(largeReadme, "utf8")));

      // Clear and unpageable budget
      store.clear();
      expect(store.size).toBe(0);
      expect(() => store.indexModel(baseModel, 64)).toThrow(/payload budget/);
    });

    it("hydrates chunked template files in McpTemplateApp and surfaces errors on failure", async () => {
      const largeReadme = makeLargeTemplateFile(82 * 1024);
      const store = new TemplateContentStore();
      const fullModel: TemplateBundleViewData = {
        mode: "cid",
        cid: "bafy-tpl-ui",
        title: "Hydrated Template",
        description: "Test template",
        entry: "template.yaml",
        schemaCid: canonicalTemplateSchemaCid,
        sourceLabel: "ipfs://bafy-tpl-ui",
        definition: SAMPLE_DEFINITION,
        totalBytes: Buffer.byteLength(largeReadme, "utf8"),
        truncatedCount: 0,
        files: [
          {
            sourcePath: "README.md.liquid",
            outputPath: "README.md",
            isLiquid: true,
            encoding: "utf8",
            content: largeReadme,
            sizeBytes: Buffer.byteLength(largeReadme, "utf8"),
            truncated: false,
          },
        ],
      };
      const indexed = store.indexModel(fullModel);
      const query = vi.fn((name: string, input: unknown) => {
        expect(name).toBe("read_template_chunk");
        const { path, part } = input as { path: string; part: number };
        return Promise.resolve({
          content: [],
          structuredContent: store.readChunk("bafy-tpl-ui", path, part),
        });
      });

      let stateListener: ((next: unknown) => void) | undefined;
      const runtime = {
        current: {
          meta: {
            bundle: { cid: "bafy-tpl-ui" },
            revision: 1,
            writable: false,
            dirty: false,
            viewState: {
              inputs: { appName: "Acme" },
              selectedPath: "README.md",
              viewMode: "rendered",
              shell: "posix",
              targetDir: "./out",
            },
          },
          model: indexed,
          citations: [],
        },
        hostContext: { theme: "light" },
        subscribe: (fn: (next: unknown) => void) => {
          stateListener = fn;
          return () => {};
        },
        subscribeHostContext: () => () => {},
        setViewState: vi.fn(async () => {}),
        setCitations: vi.fn(async () => {}),
        query,
      };

      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => {
        root.render(
          createElement(McpTemplateApp, { runtime: runtime as never }),
        );
        await Promise.resolve();
      });
      await vi.waitFor(() => {
        expect(container.textContent).toContain("END-OF-LARGE-TEMPLATE-MARKER");
      });
      const initialCalls = query.mock.calls.length;
      expect(initialCalls).toBeGreaterThan(0);

      // Re-emitting the same chunked model reuses the hydration cache without re-fetching
      await act(async () => {
        stateListener?.({
          ...runtime.current,
          model: { ...indexed, files: [...indexed.files] },
        });
        await Promise.resolve();
      });
      expect(query.mock.calls.length).toBe(initialCalls);
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });

      // Error state on chunk failure
      const failingRuntime = {
        ...runtime,
        query: vi.fn(() =>
          Promise.reject(new Error("template chunk read failed")),
        ),
      };
      const errContainer = document.createElement("div");
      document.body.appendChild(errContainer);
      const errRoot = createRoot(errContainer);
      await act(async () => {
        errRoot.render(
          createElement(McpTemplateApp, { runtime: failingRuntime as never }),
        );
        await Promise.resolve();
      });
      await vi.waitFor(() => {
        const alert = errContainer.querySelector('[role="alert"]');
        expect(alert?.textContent).toContain("template chunk read failed");
      });
      await act(async () => {
        errRoot.unmount();
        await Promise.resolve();
      });

      // Error state when read_template_chunk returns an MCP tool error result (isError: true)
      const toolErrorRuntime = {
        ...runtime,
        query: vi.fn(() =>
          Promise.resolve({
            isError: true,
            content: [{ type: "text" as const, text: "chunk store error" }],
          }),
        ),
      };
      const toolErrContainer = document.createElement("div");
      document.body.appendChild(toolErrContainer);
      const toolErrRoot = createRoot(toolErrContainer);
      await act(async () => {
        toolErrRoot.render(
          createElement(McpTemplateApp, {
            runtime: toolErrorRuntime as never,
          }),
        );
        await Promise.resolve();
      });
      await vi.waitFor(() => {
        const alert = toolErrContainer.querySelector('[role="alert"]');
        expect(alert?.textContent).toContain("chunk store error");
      });
      await act(async () => {
        toolErrRoot.unmount();
        await Promise.resolve();
      });
    });
  },
);
