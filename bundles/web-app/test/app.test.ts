import { createOpenSession, type OpenStorage } from "@ipab/open-sdk";
import {
  createViewerMcpServer,
  MCP_APPS_MIME_TYPE,
} from "@ipab/open-sdk/mcp-apps";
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
    const storage: OpenStorage = {
      open: () => Promise.resolve(bundle),
      save: () => Promise.reject(new Error("Read-only viewer must not save")),
      submit: () => Promise.resolve(),
    };
    const session = await createOpenSession({
      editor: webAppViewer,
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
        "session_state",
        "close",
      ]);

      for (const name of ["show_web_app", "read_descriptor"]) {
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
    } finally {
      await client.close();
      await server.close();
      await session.close();
    }
  });
});
