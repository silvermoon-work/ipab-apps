import { afterEach, describe, expect, it, vi } from "vitest";
import { runKernelApp } from "@ipab/app-sdk";
import { encodeSchema } from "@ipab/bundle";
import {
  createViewerSession,
  type ViewerBundleLoader,
  type ViewerBundleReader,
  createViewerMcpServer,
  MCP_APPS_MIME_TYPE,
} from "@ipab/viewer-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  createTemplateViewer,
  createTemplateViewerKernelApp,
  createTemplateViewStateSchema,
  guardViewerSessionPayloadBudget,
  MAX_KERNEL_PAYLOAD_BYTES,
  MCP_VIEWER_ASSET_PATH,
  parseTemplateViewerArgv,
  readUiAssetChunk,
  supportedTypes,
  templateBundleType,
  templateCodec,
  templateViewDataModel,
  templateViewer,
  VIEWER_RESOURCE_URI,
} from "../src/server/app.js";

vi.mock("@ipab/app-sdk", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    runKernelApp: vi.fn(),
  };
});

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
  "",
].join("\n");

const exitCode = process.exitCode;
afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.mocked(runKernelApp).mockReset();
});

function streamOf(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

const NEXT_CID = "bafybeihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";

async function createMemoryLoader(): Promise<ViewerBundleLoader> {
  const typeCid = (await encodeSchema(templateBundleType)).cid.toString();
  const files: Record<string, string> = {
    "template.yaml": BASE_TEMPLATE_YAML,
    "project/package.json.liquid": '{"name": {{ name | json }}}',
    "project/README.md": "# Hello\n",
  };
  const bundle: ViewerBundleReader = {
    cid: SAMPLE_CID,
    typeCid,
    type: structuredClone(templateBundleType),
    manifest: {
      entry: "template.yaml",
      type: ".bundle-type.yaml",
      title: "Demo Template",
      description: "Read-only template fixture",
    },
    files: Object.keys(files),
    readFile(path) {
      const content = files[path];
      if (content === undefined) {
        return Promise.reject(new Error(`Missing fixture file: ${path}`));
      }
      return Promise.resolve(streamOf(content));
    },
  };
  return {
    open(cid: string) {
      if (cid !== SAMPLE_CID && cid !== NEXT_CID) {
        return Promise.reject(new Error(`Unexpected CID: ${cid}`));
      }
      return Promise.resolve({
        ...bundle,
        cid,
        manifest: {
          ...bundle.manifest,
          title: cid === NEXT_CID ? "Next Template" : bundle.manifest.title,
        },
      });
    },
  };
}

describe("Template Viewer MCP App startup", { tags: ["mock"] }, () => {
  it("starts runKernelApp with template viewer kernel app", async () => {
    vi.resetModules();
    vi.mocked(runKernelApp).mockResolvedValue(undefined);
    await import("../src/server/main.js");
    expect(runKernelApp).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.any(Function) as unknown,
        notify: expect.any(Function) as unknown,
        stop: expect.any(Function) as unknown,
      }),
    );
  });

  it("ignores --ipab-* L1 host launch markers while keeping strict argv validation", () => {
    expect(
      parseTemplateViewerArgv([
        SAMPLE_CID,
        "--ipab-run-id=11111111-1111-4111-8111-111111111111",
        "--ipab-activity-id=22222222-2222-4222-8222-222222222222",
      ]),
    ).toEqual({ bundleCid: SAMPLE_CID });
    expect(
      parseTemplateViewerArgv([
        "--ipab-run-id=run-1",
        "--no-open",
        SAMPLE_CID,
        "--ipab-extra=1",
      ]),
    ).toEqual({ bundleCid: SAMPLE_CID });
    expect(() =>
      parseTemplateViewerArgv([SAMPLE_CID, "--ipab-run-id=run-1", "--unknown"]),
    ).toThrow(/Expected exactly one content Bundle CID/);
    expect(() => parseTemplateViewerArgv([SAMPLE_CID, "--ipab-"])).toThrow(
      /Expected exactly one content Bundle CID/,
    );
    expect(() => parseTemplateViewerArgv(["--ipab-run-id=run-1"])).toThrow(
      /Expected exactly one content Bundle CID/,
    );
  });

  it("reports startup errors and exits with code 1", async () => {
    vi.resetModules();
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(runKernelApp).mockRejectedValue(new Error("Missing bundle CID"));
    await import("../src/server/main.js");
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(1);
    });
    expect(diagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Missing bundle CID" }),
    );
  });
});

describe(
  "Template Viewer read-only MCP Apps contract",
  { tags: ["unit"] },
  () => {
    it("exposes read-only viewer tools, ui:// viewer resource, and rejects writes", async () => {
      expect("save" in templateCodec).toBe(false);
      expect(() => templateViewDataModel.parse({ invalid: true })).toThrow(
        "Invalid template viewer payload.",
      );
      const declaredTypes = await supportedTypes(templateViewer);
      expect(declaredTypes).toHaveLength(1);
      const loader = await createMemoryLoader();
      const session = await createViewerSession({
        viewer: templateViewer,
        bundleCid: SAMPLE_CID,
        loader,
      });

      const readAppAsset = vi.fn((path: string) => {
        expect(path).toBe(MCP_VIEWER_ASSET_PATH);
        return Promise.resolve(
          new TextEncoder().encode(
            '<!doctype html><html><body><div id="ipab-mcp-viewer"></div></body></html>',
          ),
        );
      });

      const server = createViewerMcpServer(templateViewer, session, {
        readAppAsset,
      });
      const client = new Client({
        name: "template-viewer-mcp-test",
        version: "1.0.0",
      });
      const [left, right] = InMemoryTransport.createLinkedPair();
      await server.connect(right);
      await client.connect(left);

      try {
        const { tools } = await client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual([
          "show_template",
          "read_template",
          "read_template_chunk",
          "set_citations",
          "get_view_state",
          "set_view_state",
          "session_state",
        ]);
        expect(tools.map((tool) => tool.name)).not.toContain("save");

        const initialViewState = await client.callTool({
          name: "get_view_state",
          arguments: {},
        });
        expect(initialViewState.isError).not.toBe(true);
        expect(initialViewState.structuredContent).toMatchObject({
          viewStateSeq: 0,
          viewState: {
            inputs: { name: "my-project", description: "" },
            selectedPath: "README.md",
            viewMode: "rendered",
            shell: "powershell",
            targetDir: "",
          },
        });

        const updatedViewState = await client.callTool({
          name: "set_view_state",
          arguments: {
            state: {
              inputs: { name: "demo-app", description: "preview" },
              selectedPath: "README.md",
              viewMode: "split",
              shell: "posix",
              targetDir: "./out",
            },
          },
        });
        expect(updatedViewState.isError).not.toBe(true);
        expect(session.state().meta).toMatchObject({
          revision: 0,
          readOnly: true,
          bundleCid: SAMPLE_CID,
          viewStateSeq: 1,
          viewState: {
            inputs: { name: "demo-app", description: "preview" },
            selectedPath: "README.md",
            viewMode: "split",
            shell: "posix",
            targetDir: "./out",
          },
        });

        const { resources } = await client.listResources();
        expect(resources).toEqual([
          expect.objectContaining({
            uri: VIEWER_RESOURCE_URI,
            mimeType: MCP_APPS_MIME_TYPE,
          }),
        ]);

        const shown = await client.callTool({
          name: "show_template",
          arguments: {},
        });
        expect(shown.isError).not.toBe(true);
        const shownText = (
          shown.content as Array<{ type: string; text: string }>
        )[0]!.text;
        expect(shownText).toContain("Demo Template");
        expect(shownText).toContain("package.json");

        const read = await client.callTool({
          name: "read_template",
          arguments: {},
        });
        expect(read.isError).not.toBe(true);
        expect(read.structuredContent).toMatchObject({
          model: { title: "Demo Template" },
        });

        const resource = await client.readResource({
          uri: VIEWER_RESOURCE_URI,
        });
        expect(readAppAsset).toHaveBeenCalledTimes(1);
        expect(resource.contents[0]).toMatchObject({
          uri: VIEWER_RESOURCE_URI,
          mimeType: MCP_APPS_MIME_TYPE,
        });

        const directive = {
          citations: [
            { locator: "template:overview", ref: 1 },
            { locator: "parameter:name", ref: 2 },
          ],
          panelOpen: true,
          picking: true,
          focus: 2,
          scroll: false,
        };
        const cited = await client.callTool({
          name: "set_citations",
          arguments: directive,
        });
        expect(cited.isError).not.toBe(true);
        expect(session.state().meta).toMatchObject({
          revision: 0,
          readOnly: true,
          citations: { seq: 1, ...directive },
        });
        const citedState = await client.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(citedState.structuredContent).toMatchObject({
          meta: { citations: { seq: 1, ...directive } },
        });
      } finally {
        await client.close();
        await server.close();
        await session.close();
      }
    });

    it("rejects unknown selectedPath and oversized viewState before commit without advancing viewStateSeq", async () => {
      const loader = await createMemoryLoader();
      const viewer = createTemplateViewer();
      const session = await createViewerSession({
        viewer,
        bundleCid: SAMPLE_CID,
        loader,
      });
      const server = createViewerMcpServer(viewer, session, {
        readAppAsset: () =>
          Promise.resolve(new TextEncoder().encode("<html/>")),
      });
      const client = new Client({ name: "test-client", version: "1.0.0" });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);
      try {
        const validState = {
          inputs: { name: "valid-app", description: "" },
          selectedPath: "README.md",
          viewMode: "rendered" as const,
          shell: "posix" as const,
          targetDir: "./out",
        };
        const validRes = await client.callTool({
          name: "set_view_state",
          arguments: { state: validState },
        });
        expect(validRes.isError).not.toBe(true);

        const badPathRes = await client.callTool({
          name: "set_view_state",
          arguments: {
            state: {
              ...validState,
              selectedPath: "does/not/exist.txt",
            },
          },
        });
        expect(badPathRes.isError).toBe(true);

        const oversizedPayload = "a".repeat(40 * 1024);
        const oversizedRes = await client.callTool({
          name: "set_view_state",
          arguments: {
            state: {
              ...validState,
              inputs: { ...validState.inputs, name: oversizedPayload },
            },
          },
        });
        expect(oversizedRes.isError).toBe(true);

        const afterGet = await client.callTool({
          name: "get_view_state",
          arguments: {},
        });
        expect(afterGet.isError).not.toBe(true);
        expect(afterGet.structuredContent).toMatchObject({
          viewStateSeq: 1,
          viewState: validState,
        });

        const afterSession = await client.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(afterSession.isError).not.toBe(true);
        expect(afterSession.structuredContent).toMatchObject({
          meta: {
            viewStateSeq: 1,
            viewState: validState,
          },
        });
      } finally {
        await client.close();
        await server.close();
        await session.close();
      }
    });

    it("enforces session_state combined budget and empty-file template selectedPath rules", () => {
      const largeModel = {
        mode: "cid" as const,
        sourceLabel: SAMPLE_CID,
        cid: SAMPLE_CID,
        title: "Large Model",
        description: "d".repeat(10 * 1024),
        entry: "template.yaml",
        schemaCid: SAMPLE_CID,
        definition: {
          version: 1 as const,
          root: "project" as const,
          parameters: {},
          render: { suffix: ".liquid" as const },
        },
        files: [],
        totalBytes: 0,
        truncatedCount: 0,
      };
      const schema = createTemplateViewStateSchema(() => ({
        model: largeModel,
        bundleCid: SAMPLE_CID,
        typeCid: SAMPLE_CID,
        validPaths: new Set(),
      }));

      // Empty template only allows selectedPath: ""
      expect(
        schema.safeParse({
          inputs: { name: "ok" },
          selectedPath: "",
          viewMode: "rendered",
          shell: "posix",
          targetDir: "./out",
        }).success,
      ).toBe(true);
      expect(
        schema.safeParse({
          inputs: { name: "ok" },
          selectedPath: "README.md",
          viewMode: "rendered",
          shell: "posix",
          targetDir: "./out",
        }).success,
      ).toBe(false);

      // 15 KiB input fits get_view_state (~31 KiB) but pushes session_state (model+meta ~41 KiB + state ~30 KiB) over budget
      const combinedOverflow = schema.safeParse({
        inputs: { name: "x".repeat(15 * 1024) },
        selectedPath: "",
        viewMode: "rendered",
        shell: "posix",
        targetDir: "./out",
      });
      expect(combinedOverflow.success).toBe(false);

      // Pre-load fallback still enforces the viewState serialized response budget
      const unloadedSchema = createTemplateViewStateSchema(() => undefined);
      expect(
        unloadedSchema.safeParse({
          inputs: { name: "ok" },
          selectedPath: "README.md",
          viewMode: "rendered",
          shell: "posix",
          targetDir: "./out",
        }).success,
      ).toBe(true);
      expect(
        unloadedSchema.safeParse({
          inputs: { name: "x".repeat(40 * 1024) },
          selectedPath: "README.md",
          viewMode: "rendered",
          shell: "posix",
          targetDir: "./out",
        }).success,
      ).toBe(false);
    });

    it("enforces real candidate session_state budget across set_citations and set_view_state in both orders and rejects oversized citations", async () => {
      const loader = await createMemoryLoader();
      const baseState = {
        inputs: { name: "demo", description: "" },
        selectedPath: "README.md",
        viewMode: "rendered" as const,
        shell: "posix" as const,
        targetDir: "./out",
      };
      const sixteenKiB = "a".repeat(16 * 1024);
      const thirtyThreeKiB = "c".repeat(33 * 1024);
      const sixtyFourKiB = "z".repeat(64 * 1024);

      const makeCitation = (excerpt: string) => ({
        locator: "README.md#L1",
        label: "README.md",
        excerpt,
      });

      const connectGuarded = async (budgetOverride?: number) => {
        const viewer = createTemplateViewer();
        const rawSession = await createViewerSession({
          viewer,
          bundleCid: SAMPLE_CID,
          loader,
        });
        const session =
          budgetOverride === undefined
            ? guardViewerSessionPayloadBudget(rawSession)
            : guardViewerSessionPayloadBudget(rawSession, budgetOverride);
        const server = createViewerMcpServer(viewer, session, {
          readAppAsset: () =>
            Promise.resolve(new TextEncoder().encode("<html/>")),
        });
        const client = new Client({ name: "test-client", version: "1.0.0" });
        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        await Promise.all([
          server.connect(serverTransport),
          client.connect(clientTransport),
        ]);
        return { session, server, client };
      };

      // Order A: 16 KiB set_citations first, then 16 KiB set_view_state must be rejected
      {
        const { session, server, client } = await connectGuarded();
        try {
          expect(session.status).toBe("open");
          expect(session.revision).toBeGreaterThanOrEqual(0);
          const unsub = session.subscribe(() => {});
          unsub();

          // Standalone 33 KiB and 64 KiB citations are rejected before commit
          for (const largeExcerpt of [thirtyThreeKiB, sixtyFourKiB]) {
            const rejected = await client.callTool({
              name: "set_citations",
              arguments: { citations: [makeCitation(largeExcerpt)] },
            });
            expect(rejected.isError).toBe(true);
            const errText =
              (rejected.content as { text?: string }[])[0]?.text ?? "";
            expect(Buffer.byteLength(errText, "utf8")).toBeLessThan(512);
          }

          // Panel-only & clear citations work and advance seq normally
          const panelRes = await client.callTool({
            name: "set_citations",
            arguments: { panelOpen: true, picking: false },
          });
          expect(panelRes.isError).not.toBe(true);
          const clearRes = await client.callTool({
            name: "set_citations",
            arguments: { citations: [] },
          });
          expect(clearRes.isError).not.toBe(true);

          // Set 16 KiB citations -> succeeds (seq 3)
          const citOk = await client.callTool({
            name: "set_citations",
            arguments: {
              citations: [makeCitation(sixteenKiB)],
              panelOpen: true,
              focus: "README.md#L1",
              scroll: true,
            },
          });
          expect(citOk.isError).not.toBe(true);
          expect(
            (citOk.structuredContent as { citations: { seq: number } })
              .citations.seq,
          ).toBe(3);

          // Now 16 KiB inputs.name in set_view_state pushes combined session_state > 65536 -> rejected
          const vsRejected = await client.callTool({
            name: "set_view_state",
            arguments: {
              state: {
                ...baseState,
                inputs: { ...baseState.inputs, name: sixteenKiB },
              },
            },
          });
          expect(vsRejected.isError).toBe(true);
          const vsErrText =
            (vsRejected.content as { text?: string }[])[0]?.text ?? "";
          expect(Buffer.byteLength(vsErrText, "utf8")).toBeLessThan(512);

          // Verify prior viewStateSeq (0), citations.seq (3), and readable session_state
          const afterVs = await client.callTool({
            name: "get_view_state",
            arguments: {},
          });
          expect(afterVs.isError).not.toBe(true);
          expect(afterVs.structuredContent).toMatchObject({ viewStateSeq: 0 });

          const afterSession = await client.callTool({
            name: "session_state",
            arguments: {},
          });
          expect(afterSession.isError).not.toBe(true);
          expect(
            Buffer.byteLength(JSON.stringify(afterSession), "utf8"),
          ).toBeLessThanOrEqual(MAX_KERNEL_PAYLOAD_BYTES);
          expect(afterSession.structuredContent).toMatchObject({
            meta: {
              viewStateSeq: 0,
              citations: { seq: 3 },
            },
          });
        } finally {
          await client.close();
          await server.close();
          await session.close();
          expect(session.status).toBe("closed");
          expect(() => session.setCitations({ panelOpen: false })).toThrow();
          expect(() => session.setViewState(baseState)).toThrow();
        }
      }

      // Order B: 16 KiB set_view_state first, then 16 KiB set_citations must be rejected
      {
        const { session, server, client } = await connectGuarded();
        try {
          const vsOk = await client.callTool({
            name: "set_view_state",
            arguments: {
              state: {
                ...baseState,
                inputs: { ...baseState.inputs, name: sixteenKiB },
              },
            },
          });
          expect(vsOk.isError).not.toBe(true);
          expect(vsOk.structuredContent).toMatchObject({ viewStateSeq: 1 });

          // Now 16 KiB citations pushes combined session_state > 65536 -> rejected
          const citRejected = await client.callTool({
            name: "set_citations",
            arguments: { citations: [makeCitation(sixteenKiB)] },
          });
          expect(citRejected.isError).toBe(true);
          const citErrText =
            (citRejected.content as { text?: string }[])[0]?.text ?? "";
          expect(Buffer.byteLength(citErrText, "utf8")).toBeLessThan(512);

          // Verify citations stays null, viewStateSeq stays 1, session_state readable
          const afterSession = await client.callTool({
            name: "session_state",
            arguments: {},
          });
          expect(afterSession.isError).not.toBe(true);
          expect(
            Buffer.byteLength(JSON.stringify(afterSession), "utf8"),
          ).toBeLessThanOrEqual(MAX_KERNEL_PAYLOAD_BYTES);
          expect(afterSession.structuredContent).toMatchObject({
            meta: {
              viewStateSeq: 1,
              citations: null,
            },
          });
        } finally {
          await client.close();
          await server.close();
          await session.close();
        }
      }

      // Cover direct viewStateBytes > maxResponseBytes rejection
      {
        const { session, server, client } = await connectGuarded(512);
        try {
          const vsRejected = await client.callTool({
            name: "set_view_state",
            arguments: { state: baseState },
          });
          expect(vsRejected.isError).toBe(true);
        } finally {
          await client.close();
          await server.close();
          await session.close();
        }
      }
    });
  },
);

describe("Template Viewer ui_asset_chunk helper", { tags: ["unit"] }, () => {
  it("reads chunked UI assets from string or Uint8Array readers and validates bounds", async () => {
    const manifest = JSON.stringify({
      chunked: true,
      count: 2,
      totalBytes: 12,
    });
    const files: Record<string, Uint8Array> = {
      "resources/mcp/ui-manifest.json": new TextEncoder().encode(manifest),
      "resources/mcp/ui-chunk-0.b64": new TextEncoder().encode("AAAA"),
      "resources/mcp/ui-chunk-1.b64": new TextEncoder().encode("BBBB"),
    };
    const readBinary = (path: string) => {
      const value = files[path];
      if (!value) return Promise.reject(new Error(`Missing ${path}`));
      return Promise.resolve(value);
    };
    await expect(readUiAssetChunk(0, readBinary)).resolves.toEqual({
      part: 0,
      count: 2,
      totalBytes: 12,
      dataBase64: "AAAA",
    });
    await expect(
      readUiAssetChunk(1, (path) =>
        Promise.resolve(new TextDecoder().decode(files[path])),
      ),
    ).resolves.toEqual({
      part: 1,
      count: 2,
      totalBytes: 12,
      dataBase64: "BBBB",
    });
    await expect(readUiAssetChunk(2, readBinary)).rejects.toThrow(RangeError);
    await expect(readUiAssetChunk(-1, readBinary)).rejects.toThrow(RangeError);
    await expect(
      readUiAssetChunk(0, () =>
        Promise.resolve(
          JSON.stringify({ chunked: false, count: 0, totalBytes: 0 }),
        ),
      ),
    ).rejects.toThrow(RangeError);
  });

  it("constructs and stops a kernel app via createTemplateViewerKernelApp", async () => {
    const app = createTemplateViewerKernelApp();
    expect(typeof app.request).toBe("function");
    expect(typeof app.notify).toBe("function");
    expect(typeof app.stop).toBe("function");
    await app.stop?.(undefined as never);
  });

  it("exposes ui_asset_chunk tool when createTemplateViewer receives readAsset", async () => {
    const loader = await createMemoryLoader();
    const viewer = createTemplateViewer((path) => {
      if (path === "resources/mcp/ui-manifest.json") {
        return Promise.resolve(
          JSON.stringify({ chunked: true, count: 1, totalBytes: 4 }),
        );
      }
      if (path === "resources/mcp/ui-chunk-0.b64") {
        return Promise.resolve("dGVzdA==");
      }
      return Promise.reject(new Error(`Unexpected asset ${path}`));
    });
    const session = await createViewerSession({
      viewer,
      bundleCid: SAMPLE_CID,
      loader,
    });
    const server = createViewerMcpServer(viewer, session, {
      readAppAsset: () => Promise.resolve(new TextEncoder().encode("<html/>")),
    });
    const client = new Client({ name: "chunk-test", version: "1.0.0" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    await client.connect(left);
    try {
      const res = await client.callTool({
        name: "ui_asset_chunk",
        arguments: { part: 0 },
      });
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent).toEqual({
        part: 0,
        count: 1,
        totalBytes: 4,
        dataBase64: "dGVzdA==",
      });
    } finally {
      await client.close();
      await server.close();
      await session.close();
    }
  });
});
