import {
  createViewerSession,
  createViewerMcpServer,
  MCP_APPS_MIME_TYPE,
  type ViewerStorage,
} from "@ipab/viewer-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import {
  supportedTypes,
  VIEW_ASSET,
  VIEW_URI,
  webAppCodec,
  webAppViewer,
} from "../src/server/app.js";
import { CID, makeBundle } from "./fixtures.js";

describe("Web App read-only Viewer MCP contract", { tags: ["unit"] }, () => {
  it("exposes read-only viewer tools, ui:// view resource, and rejects writes", async () => {
    expect("save" in webAppCodec).toBe(false);
    const declared = await supportedTypes(webAppViewer);
    expect(declared).toHaveLength(1);

    const bundle = await makeBundle();
    const nextCid =
      "bafybeidpkf35q7n4zbu4fsmln3s2sifwb6ergcv5mtrbeiomcthjaaj4xm";
    const save = vi.fn(() =>
      Promise.reject(new Error("Read-only viewer must not save")),
    );
    const submit = vi.fn(() => Promise.resolve());
    const storage: ViewerStorage = {
      open: (cid) => Promise.resolve({ ...bundle, cid }),
      save,
      submit,
    };
    const session = await createViewerSession({
      viewer: webAppViewer,
      bundleCid: CID,
      storage,
      readOnly: true,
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
        "load_bundle",
        "set_citations",
        "get_view_state",
        "set_view_state",
        "session_state",
        "close",
        "session_suspend",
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
        dirty: false,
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

      await expect(session.save()).rejects.toThrow();
      expect(save).not.toHaveBeenCalled();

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
        dirty: false,
        citations: { citations, panelOpen: true, picking: true, focus: 2 },
      });
      const loaded = await client.callTool({
        name: "load_bundle",
        arguments: { bundleCid: nextCid },
      });
      expect(loaded.isError).not.toBe(true);
      expect(session.state()).toMatchObject({
        model: { bundleCid: nextCid },
        meta: {
          revision: 1,
          confirmedCid: nextCid,
          dirty: false,
          readOnly: true,
          viewState: { currentPage: "web/index.html" },
        },
      });
      const closed = await client.callTool({ name: "close", arguments: {} });
      expect(closed.isError).not.toBe(true);
      expect(submit).toHaveBeenCalledWith(nextCid, expect.anything());
    } finally {
      await client.close();
      await server.close();
      await session.close();
    }
  });
});
