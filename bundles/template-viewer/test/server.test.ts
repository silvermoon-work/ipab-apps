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
  MCP_VIEWER_ASSET_PATH,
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
