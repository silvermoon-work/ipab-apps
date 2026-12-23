import {
  createViewerSession,
  createViewerMcpServer,
  MCP_APPS_MIME_TYPE,
  type ViewerBundleLoader,
} from "@ipab/viewer-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import {
  createWebAppViewer,
  guardViewerSessionPayloadBudget,
  MAX_KERNEL_PAYLOAD_BYTES,
  parseWebAppViewerArgv,
  readUiAssetChunk,
  supportedTypes,
  VIEW_ASSET,
  VIEW_URI,
  webAppCodec,
  webAppViewer,
} from "../src/server/app.js";
import { formatSelectionsModelContext } from "../src/shared/model.js";
import { CID, makeBundle } from "./fixtures.js";

describe("Web App read-only Viewer MCP contract", { tags: ["unit"] }, () => {
  it("ignores --ipab-* L1 host launch markers while keeping strict argv validation", () => {
    expect(
      parseWebAppViewerArgv([
        CID,
        "--ipab-run-id=11111111-1111-4111-8111-111111111111",
        "--ipab-activity-id=22222222-2222-4222-8222-222222222222",
      ]),
    ).toEqual({ bundleCid: CID });
    expect(
      parseWebAppViewerArgv([
        "--ipab-run-id=run-1",
        "--no-open",
        CID,
        "--ipab-extra=1",
      ]),
    ).toEqual({ bundleCid: CID });
    expect(() =>
      parseWebAppViewerArgv([CID, "--ipab-run-id=run-1", "--unknown"]),
    ).toThrow(/Expected exactly one content Bundle CID/);
    expect(() => parseWebAppViewerArgv([CID, "--ipab-"])).toThrow(
      /Expected exactly one content Bundle CID/,
    );
    expect(() => parseWebAppViewerArgv(["--ipab-run-id=run-1"])).toThrow(
      /Expected exactly one content Bundle CID/,
    );
  });

  it("exposes read-only viewer tools and ui:// view resource", async () => {
    expect("save" in webAppCodec).toBe(false);
    const declared = await supportedTypes(webAppViewer);
    expect(declared).toHaveLength(1);

    const bundle = await makeBundle();
    const loader: ViewerBundleLoader = {
      open: (cid: string) => Promise.resolve({ ...bundle, cid }),
    };
    const session = await createViewerSession({
      viewer: webAppViewer,
      bundleCid: CID,
      loader,
    });

    const readAppAsset = vi.fn((path: string) => {
      expect(path).toBe(VIEW_ASSET);
      return Promise.resolve(
        new TextEncoder().encode('<html><div id="web-app"></div></html>'),
      );
    });

    const server = createViewerMcpServer(webAppViewer, session, {
      readAppAsset,
    });
    const client = new Client({ name: "web-app-test", version: "1.0.0" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    await client.connect(left);

    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        "show_web_app",
        "read_descriptor",
        "ui_asset_chunk",
        "read_asset_chunk",
        "set_citations",
        "get_view_state",
        "set_view_state",
        "session_state",
      ]);

      const initialViewState = await client.callTool({
        name: "get_view_state",
        arguments: {},
      });
      expect(initialViewState.isError).not.toBe(true);
      expect(initialViewState.structuredContent).toMatchObject({
        viewStateSeq: 0,
        viewState: { currentPage: "web/index.html" },
      });

      const updatedViewState = await client.callTool({
        name: "set_view_state",
        arguments: { state: { currentPage: "web/pages/about.html" } },
      });
      expect(updatedViewState.isError).not.toBe(true);
      expect(session.state().meta).toMatchObject({
        revision: 0,
        readOnly: true,
        viewStateSeq: 1,
        viewState: { currentPage: "web/pages/about.html" },
      });

      for (const name of ["show_web_app", "read_descriptor"]) {
        expect(
          tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint,
        ).toBe(true);
        const result = await client.callTool({ name, arguments: {} });
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toMatchObject({
          version: 1,
          title: "Demo",
          entry: "web/index.html",
          bundleCid: CID,
          readOnly: true,
          pages: ["web/index.html"],
          assetCount: 1,
        });
      }

      const resource = await client.readResource({ uri: VIEW_URI });
      expect(readAppAsset).toHaveBeenCalledTimes(1);
      expect(resource.contents[0]).toMatchObject({
        uri: VIEW_URI,
        mimeType: MCP_APPS_MIME_TYPE,
        text: expect.stringContaining('id="web-app"') as unknown,
      });

      const citations = [
        {
          locator: "web-app:stage:web/index.html",
          ref: 2,
          region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4, unit: "ratio" },
        },
      ];
      const annotated = await client.callTool({
        name: "set_citations",
        arguments: { citations, panelOpen: true, picking: true, focus: 2 },
      });
      expect(annotated.isError).not.toBe(true);
      expect(session.state().meta).toMatchObject({
        revision: 0,
        readOnly: true,
        citations: { citations, panelOpen: true, picking: true, focus: 2 },
      });
    } finally {
      await client.close();
      await server.close();
      await session.close();
    }
  });

  it("reads chunked UI assets from string or binary readers and rejects out-of-range parts", async () => {
    const manifest = JSON.stringify({
      chunked: true,
      count: 2,
      totalBytes: 10,
    });
    const encoder = new TextEncoder();
    const binaryReader = vi.fn((path: string) => {
      if (path.endsWith("ui-manifest.json")) {
        return Promise.resolve(encoder.encode(manifest));
      }
      if (path.endsWith("ui-chunk-0.b64")) {
        return Promise.resolve(encoder.encode("AAAA"));
      }
      return Promise.resolve("BBBB");
    });

    await expect(readUiAssetChunk(0, binaryReader)).resolves.toEqual({
      part: 0,
      count: 2,
      totalBytes: 10,
      dataBase64: "AAAA",
    });
    await expect(readUiAssetChunk(1, binaryReader)).resolves.toEqual({
      part: 1,
      count: 2,
      totalBytes: 10,
      dataBase64: "BBBB",
    });
    await expect(readUiAssetChunk(2, binaryReader)).rejects.toThrow(RangeError);
    await expect(
      readUiAssetChunk(0, () =>
        Promise.resolve(
          JSON.stringify({ chunked: false, count: 0, totalBytes: 5 }),
        ),
      ),
    ).rejects.toThrow(RangeError);

    const viewer = createWebAppViewer(binaryReader);
    const bundle = await makeBundle();
    const session = await createViewerSession({
      viewer,
      bundleCid: CID,
      loader: { open: (cid: string) => Promise.resolve({ ...bundle, cid }) },
    });
    const server = createViewerMcpServer(viewer, session, {
      readAppAsset: () => Promise.resolve(encoder.encode("<html></html>")),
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
        count: 2,
        totalBytes: 10,
        dataBase64: "AAAA",
      });
    } finally {
      await client.close();
      await server.close();
      await session.close();
    }
  });

  it("formats selection model context with short, long, and empty text excerpts", async () => {
    const bundle = await makeBundle();
    const model = await webAppCodec.load({ ...bundle, cid: CID }, {});
    const ctx = formatSelectionsModelContext(model, [
      {
        id: "sel-1",
        kind: "element",
        pagePath: "web/index.html",
        selector: "h1",
        tag: "h1",
        text: "Short",
        htmlExcerpt: "<h1>Short</h1>",
        rect: { x: 10.4, y: 20.6, width: 100.2, height: 30.8 },
      },
      {
        id: "sel-2",
        kind: "text",
        pagePath: "web/index.html",
        selector: "section.hero",
        tag: "section",
        text: "A very long selection text that exceeds twenty-eight characters",
        htmlExcerpt: "",
        rect: { x: 0, y: 0, width: 50, height: 40 },
      },
      {
        id: "sel-3",
        kind: "element",
        pagePath: "web/index.html",
        selector: "img.logo",
        tag: "img",
        text: "",
        htmlExcerpt: "",
        rect: { x: 1, y: 2, width: 3, height: 4 },
      },
    ]);
    expect(ctx.content).toHaveLength(3);
    expect(ctx.content[0]?.text).toContain('#1 h1 "Short"');
    expect(ctx.content[0]?.text).toContain("```html\n<h1>Short</h1>\n```");
    expect(ctx.content[1]?.text).toContain(
      '#2 section.hero "A very long selection tex..."',
    );
    expect(ctx.content[2]?.text).toContain("#3 img.logo\n");
  });

  it("enforces real candidate session_state budget across set_citations and set_view_state in both orders and rejects 33 KiB citations", async () => {
    const bundle = await makeBundle();
    const loader: ViewerBundleLoader = {
      open: (cid: string) => Promise.resolve({ ...bundle, cid }),
    };

    const makeCitation = (excerpt: string) => ({
      locator: "web/index.html#main",
      label: "index.html",
      excerpt,
    });

    const connectGuarded = async (budgetOverride?: number) => {
      const viewer = createWebAppViewer();
      const rawSession = await createViewerSession({
        viewer,
        bundleCid: CID,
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

    // Standalone 33 KiB and 64 KiB citations are rejected before commit
    {
      const { session, server, client } = await connectGuarded();
      try {
        expect(session.status).toBe("open");
        expect(session.revision).toBeGreaterThanOrEqual(0);
        const unsub = session.subscribe(() => {});
        unsub();

        for (const largeExcerpt of [
          "c".repeat(33 * 1024),
          "z".repeat(64 * 1024),
        ]) {
          const rejected = await client.callTool({
            name: "set_citations",
            arguments: { citations: [makeCitation(largeExcerpt)] },
          });
          expect(rejected.isError).toBe(true);
          const errText =
            (rejected.content as { text?: string }[])[0]?.text ?? "";
          expect(Buffer.byteLength(errText, "utf8")).toBeLessThan(512);
        }

        // Panel-only & clear citations succeed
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

        // Set valid citation near budget, then oversized viewState fails without mutating seq
        const nearBudgetExcerpt = "x".repeat(28 * 1024);
        const citOk = await client.callTool({
          name: "set_citations",
          arguments: {
            citations: [makeCitation(nearBudgetExcerpt)],
            panelOpen: true,
            focus: "web/index.html#main",
            scroll: true,
          },
        });
        expect(citOk.isError).not.toBe(true);

        const stateAfterCit = await client.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(stateAfterCit.isError).not.toBe(true);
        expect(
          Buffer.byteLength(JSON.stringify(stateAfterCit), "utf8"),
        ).toBeLessThanOrEqual(MAX_KERNEL_PAYLOAD_BYTES);
        expect(stateAfterCit.structuredContent).toMatchObject({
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
        expect(() =>
          session.setViewState({ currentPage: "web/index.html" }),
        ).toThrow();
      }
    }

    // Dual-order combined budget test: Order A (citations -> viewState) & Order B (viewState -> citations)
    const longPage = `web/${"p".repeat(900)}.html`;
    const mediumExcerpt = "m".repeat(1200);
    // Compute a tight budget where each alone fits, but both together overflow
    const baseProbe = await connectGuarded();
    const baseStateRes = await baseProbe.client.callTool({
      name: "session_state",
      arguments: {},
    });
    const baseBytes = Buffer.byteLength(JSON.stringify(baseStateRes), "utf8");
    await baseProbe.client.close();
    await baseProbe.server.close();
    await baseProbe.session.close();

    const tightBudget = baseBytes + 3_200;

    // Order A: citations then viewState
    {
      const { session, server, client } = await connectGuarded(tightBudget);
      try {
        const citOk = await client.callTool({
          name: "set_citations",
          arguments: { citations: [makeCitation(mediumExcerpt)] },
        });
        expect(citOk.isError).not.toBe(true);

        const vsRejected = await client.callTool({
          name: "set_view_state",
          arguments: { state: { currentPage: longPage } },
        });
        expect(vsRejected.isError).toBe(true);

        const readback = await client.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(readback.isError).not.toBe(true);
        expect(readback.structuredContent).toMatchObject({
          meta: {
            viewStateSeq: 0,
            viewState: { currentPage: "web/index.html" },
            citations: { seq: 1 },
          },
        });
      } finally {
        await client.close();
        await server.close();
        await session.close();
      }
    }

    // Order B: viewState then citations
    {
      const { session, server, client } = await connectGuarded(tightBudget);
      try {
        const vsOk = await client.callTool({
          name: "set_view_state",
          arguments: { state: { currentPage: longPage } },
        });
        expect(vsOk.isError).not.toBe(true);

        const citRejected = await client.callTool({
          name: "set_citations",
          arguments: { citations: [makeCitation(mediumExcerpt)] },
        });
        expect(citRejected.isError).toBe(true);

        const readback = await client.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(readback.isError).not.toBe(true);
        expect(readback.structuredContent).toMatchObject({
          meta: {
            viewStateSeq: 1,
            viewState: { currentPage: longPage },
            citations: null,
          },
        });
      } finally {
        await client.close();
        await server.close();
        await session.close();
      }
    }

    // Also cover direct viewStateBytes > maxResponseBytes rejection
    {
      const { session, server, client } = await connectGuarded(512);
      try {
        const vsRejected = await client.callTool({
          name: "set_view_state",
          arguments: { state: { currentPage: longPage } },
        });
        expect(vsRejected.isError).toBe(true);
      } finally {
        await client.close();
        await server.close();
        await session.close();
      }
    }
  });
});
