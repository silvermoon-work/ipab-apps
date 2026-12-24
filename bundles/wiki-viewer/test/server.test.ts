import { describe, expect, it } from "vitest";
import { encodeSchema } from "@ipab/bundle";
import type { ViewerBundleReader } from "@ipab/viewer-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  createEditableViewerMcpServer,
  createEditableViewerSession,
  createWikiViewerDefinition,
  markdownBundleType,
  MCP_VIEWER_ASSET_PATH,
  RevisionConflictError,
  VIEWER_RESOURCE_URI,
  wikiBundleType,
  type EditableViewerStorage,
} from "../src/server/app.js";
import { WikiPageChunkStore } from "../src/server/chunk-store.js";
import {
  parseEditableViewerInput,
  stripIpabHostMarkers,
  type EditableFilePatch,
} from "../src/server/editable-runtime.js";
import {
  getLoadedWiki,
  isMarkdownPath,
  isYamlPath,
  loadWikiBundle,
  parseWikiManifest,
  readPageChunk,
  validateSafeBundlePath,
} from "../src/server/load.js";
import {
  MAX_KERNEL_PAYLOAD_BYTES,
  measureJsonRpcToolResultBytes,
} from "../src/server/session-budget.js";
import { decodeUtf8Chunks } from "../src/shared/chunking.js";
import type { WikiModel, WikiPageContent } from "../src/shared/model.js";

const WIKI_CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const SAVED_CID = "bafybeihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const SINGLE_CID =
  "bafybeiczsscdsbs7ffqz55asqdf3smv6klcw3gofszvwlyarci47bgf354";

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function createMemoryBundleReader(options: {
  cid: string;
  typeCid: string;
  type: typeof wikiBundleType;
  entry: string;
  title: string;
  description?: string;
  files: Record<string, string | Uint8Array>;
}): ViewerBundleReader {
  const fileMap = new Map<string, Uint8Array>();
  const enc = new TextEncoder();
  for (const [path, value] of Object.entries(options.files)) {
    fileMap.set(path, typeof value === "string" ? enc.encode(value) : value);
  }
  const allPaths = Array.from(fileMap.keys()).sort();
  return {
    cid: options.cid,
    typeCid: options.typeCid,
    type: structuredClone(options.type),
    files: allPaths,
    manifest: {
      entry: options.entry,
      type: ".bundle-type.yaml",
      title: options.title,
      description: options.description ?? "",
    },
    readFile(path: string) {
      const data = fileMap.get(path);
      if (!data) {
        return Promise.reject(new Error(`File not found: ${path}`));
      }
      return Promise.resolve(streamOf(data));
    },
  };
}

async function readStreamBytes(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

function createMemoryStorage(
  bundles: Map<string, ViewerBundleReader>,
): EditableViewerStorage & { lastPatch: EditableFilePatch | null } {
  const storage: EditableViewerStorage & {
    lastPatch: EditableFilePatch | null;
  } = {
    lastPatch: null,
    open(cid: string) {
      const found = bundles.get(cid);
      if (!found) {
        return Promise.reject(new Error(`Bundle not found: ${cid}`));
      }
      return Promise.resolve(found);
    },
    async save({ baseBundle, files }) {
      storage.lastPatch = files;
      if (baseBundle) {
        const nextFiles: Record<string, Uint8Array> = {};
        for (const path of baseBundle.files) {
          nextFiles[path] = await readStreamBytes(
            await baseBundle.readFile(path),
          );
        }
        for (const [path, patch] of Object.entries(files)) {
          if (patch === null) {
            delete nextFiles[path];
          } else {
            nextFiles[path] = patch;
          }
        }
        bundles.set(
          SAVED_CID,
          createMemoryBundleReader({
            cid: SAVED_CID,
            typeCid: baseBundle.typeCid,
            type: baseBundle.type,
            entry: baseBundle.manifest.entry,
            title: baseBundle.manifest.title,
            description: baseBundle.manifest.description,
            files: nextFiles,
          }),
        );
      }
      return SAVED_CID;
    },
  };
  return storage;
}

function createStubUiAssets(): (path: string) => Promise<Uint8Array> {
  const fullHtml =
    '<!doctype html><html><body><div id="root"></div><script>console.log("wiki")</script></body></html>';
  const b64 = Buffer.from(fullHtml, "utf8").toString("base64");
  const enc = new TextEncoder();
  const assets: Record<string, string> = {
    [MCP_VIEWER_ASSET_PATH]: "<!doctype html><html><body>shell</body></html>",
    "resources/mcp/ui-manifest.json": JSON.stringify({
      chunked: true,
      count: 1,
      totalBytes: Buffer.byteLength(fullHtml, "utf8"),
    }),
    "resources/mcp/ui-chunk-0.b64": b64,
  };
  return (path: string) => {
    const val = assets[path];
    if (val === undefined) {
      return Promise.reject(new Error(`Missing UI asset: ${path}`));
    }
    return Promise.resolve(enc.encode(val));
  };
}

describe("server/chunk-store & load helpers", { tags: ["unit"] }, () => {
  it("stores, retrieves, and clears page chunks", () => {
    const store = new WikiPageChunkStore({ maxEntries: 2, chunkBytes: 1024 });
    const stored = store.put("docs/large.md", 1, "hello ".repeat(500));
    expect(stored.meta.count).toBeGreaterThan(1);
    expect(
      store.readPart(stored.contentKey, 0).dataBase64.length,
    ).toBeGreaterThan(0);
    expect(() => store.readPart(stored.contentKey, 999)).toThrow();
    expect(() => store.readPart("missing", 0)).toThrow();
    // Eviction when maxEntries exceeded
    store.put("a.md", 1, "a");
    store.put("b.md", 1, "b");
    expect(() => store.readPart(stored.contentKey, 0)).toThrow();
    store.clear();
  });

  it("validates markdown/yaml paths, safe paths, and wiki manifest", () => {
    expect(isMarkdownPath("docs/guide.md")).toBe(true);
    expect(isMarkdownPath("docs/guide.markdown")).toBe(true);
    expect(isMarkdownPath("docs/image.png")).toBe(false);
    expect(isYamlPath("wiki.yaml")).toBe(true);
    expect(isYamlPath("wiki.yml")).toBe(true);
    expect(isYamlPath("wiki.json")).toBe(false);

    expect(validateSafeBundlePath("docs/guide.md", "path")).toBe(
      "docs/guide.md",
    );
    expect(() => validateSafeBundlePath("../etc/passwd", "path")).toThrow();
    expect(() => validateSafeBundlePath("", "path")).toThrow();

    const parsed = parseWikiManifest({
      title: "Docs",
      home: "index.md",
      nav: [{ title: "Start", items: [{ path: "index.md" }] }],
    });
    expect(parsed.title).toBe("Docs");
    expect(parsed.home).toBe("index.md");
    expect(() => parseWikiManifest("bad")).toThrow();
  });

  it("strips host markers and parses editable viewer argv", () => {
    expect(
      stripIpabHostMarkers(["--ipab-session=1", "--ipab-host", "bafy456"]),
    ).toEqual(["bafy456"]);

    const parsed = parseEditableViewerInput(["--ipab-session=1", SINGLE_CID]);
    expect(parsed).toEqual({ bundleCid: SINGLE_CID });
    expect(() => parseEditableViewerInput([])).toThrow();
  });

  it("measures JSON-RPC tool result bytes", () => {
    const bytes = measureJsonRpcToolResultBytes({
      content: [{ type: "text", text: "ok" }],
      structuredContent: { ok: true },
    });
    expect(bytes).toBeGreaterThan(20);
    expect(bytes).toBeLessThan(MAX_KERNEL_PAYLOAD_BYTES);
  });
});

describe(
  "server/app unified single-doc Markdown & multi-page Wiki MCP session",
  { tags: ["unit"] },
  () => {
    it("loads a single-doc Markdown bundle, supports read/edit/CAS-conflict/save, and serves UI chunks", async () => {
      const mdTypeCid = (await encodeSchema(markdownBundleType)).cid.toString();
      const bundles = new Map<string, ViewerBundleReader>([
        [
          SINGLE_CID,
          createMemoryBundleReader({
            cid: SINGLE_CID,
            typeCid: mdTypeCid,
            type: markdownBundleType,
            entry: "README.md",
            title: "Single Doc",
            description: "Standalone markdown document",
            files: {
              "README.md":
                "---\ntitle: Single Doc\ntags: [P1]\n---\n# Single Doc\n\n## Intro\nHello single doc.\n",
            },
          }),
        ],
      ]);
      const storage = createMemoryStorage(bundles);
      const readAppAsset = createStubUiAssets();
      const definition = createWikiViewerDefinition({
        readAsset: readAppAsset,
      });

      const session = await createEditableViewerSession({
        viewer: definition,
        storage,
        bundleCid: SINGLE_CID,
        readOnly: false,
      });
      const mcpServer = createEditableViewerMcpServer(definition, session, {
        readAppAsset,
      });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await mcpServer.connect(serverTransport);
      const client = new Client({ name: "test-client", version: "1.0.0" });
      await client.connect(clientTransport);

      try {
        const stateRes = await client.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(stateRes.isError).not.toBe(true);
        const statePayload = stateRes.structuredContent as {
          model: WikiModel;
          meta: { revision: number; readOnly: boolean };
        };
        expect(statePayload.model.mode).toBe("single");
        expect(statePayload.model.entryPath).toBe("README.md");
        expect(statePayload.model.initialPage?.bodyContent).toContain(
          "Hello single doc.",
        );

        // Edit page with wrong expectedRevision -> RevisionConflictError
        const conflictRes = await client.callTool({
          name: "update_page",
          arguments: {
            path: "README.md",
            content: "# Updated\n",
            expectedRevision: 99,
          },
        });
        expect(conflictRes.isError).toBe(true);

        // Edit page with matching expectedRevision
        const editRes = await client.callTool({
          name: "update_page",
          arguments: {
            path: "README.md",
            content: "# Single Doc\n\n## Intro\nUpdated body text.\n",
            expectedRevision: 0,
          },
        });
        expect(editRes.isError).not.toBe(true);
        expect(session.dirty).toBe(true);
        expect(session.revision).toBe(1);

        // Save checkpoint
        const saveRes = await client.callTool({ name: "save", arguments: {} });
        expect(saveRes.isError).not.toBe(true);
        expect(saveRes.structuredContent).toMatchObject({
          status: "saved",
          bundleCid: SAVED_CID,
        });
        expect(session.dirty).toBe(false);
        expect(storage.lastPatch?.["README.md"]).toBeInstanceOf(Uint8Array);

        // Saving again when clean returns unchanged
        const saveAgain = await client.callTool({
          name: "save",
          arguments: {},
        });
        expect(saveAgain.structuredContent).toMatchObject({
          status: "unchanged",
          bundleCid: SAVED_CID,
        });

        // UI resource and chunk
        const resource = await client.readResource({
          uri: VIEWER_RESOURCE_URI,
        });
        const firstResource = resource.contents[0];
        expect(
          firstResource && "text" in firstResource ? firstResource.text : "",
        ).toContain("<!doctype html>");
        const uiChunk = await client.callTool({
          name: "ui_asset_chunk",
          arguments: { part: 0 },
        });
        expect(uiChunk.isError).not.toBe(true);
        expect(uiChunk.structuredContent).toMatchObject({ part: 0, count: 1 });
      } finally {
        await client.close();
        await session.close();
      }
    });

    it("loads a multi-page Wiki bundle with >64 KiB page chunking, search, navigate, create/delete, viewState, and citations", async () => {
      const wikiTypeCid = (await encodeSchema(wikiBundleType)).cid.toString();
      const bigLine =
        "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\n";
      const largePage = `# Large Spec\n\n## Details\n${bigLine.repeat(1200)}END_MARKER\n`;
      const bundles = new Map<string, ViewerBundleReader>([
        [
          WIKI_CID,
          createMemoryBundleReader({
            cid: WIKI_CID,
            typeCid: wikiTypeCid,
            type: wikiBundleType,
            entry: "wiki.yaml",
            title: "Architecture Wiki",
            description: "Multi-page knowledge base",
            files: {
              "wiki.yaml": [
                "title: Architecture Wiki",
                "home: index.md",
                "nav:",
                "  - group: Core",
                "    items:",
                "      - path: index.md",
                "        title: Home",
                "      - path: docs/large.md",
                "        title: Large Spec",
              ].join("\n"),
              "index.md":
                "# Home\nWelcome to the wiki. See [Large](docs/large.md).\n",
              "docs/large.md": largePage,
            },
          }),
        ],
      ]);
      const storage = createMemoryStorage(bundles);
      const readAppAsset = createStubUiAssets();
      const definition = createWikiViewerDefinition({
        readAsset: readAppAsset,
      });
      const session = await createEditableViewerSession({
        viewer: definition,
        storage,
        bundleCid: WIKI_CID,
        readOnly: false,
      });
      const mcpServer = createEditableViewerMcpServer(definition, session, {
        readAppAsset,
      });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await mcpServer.connect(serverTransport);
      const client = new Client({ name: "wiki-test", version: "1.0.0" });
      await client.connect(clientTransport);

      try {
        const showRes = await client.callTool({
          name: "show_wiki",
          arguments: {},
        });
        expect(showRes.isError).not.toBe(true);
        expect(showRes.structuredContent).toMatchObject({
          mode: "wiki",
          title: "Architecture Wiki",
          pageCount: 2,
        });

        const listRes = await client.callTool({
          name: "list_pages",
          arguments: {},
        });
        expect(listRes.isError).not.toBe(true);
        expect(listRes.structuredContent).toMatchObject({
          mode: "wiki",
          total: 2,
        });

        const readHomeDefault = await client.callTool({
          name: "read_page",
          arguments: {},
        });
        expect(readHomeDefault.isError).not.toBe(true);
        expect(readHomeDefault.structuredContent).toMatchObject({
          path: "index.md",
        });

        const badNav = await client.callTool({
          name: "navigate_page",
          arguments: { href: "missing.md" },
        });
        expect(badNav.isError).toBe(true);

        const badUiChunk = await client.callTool({
          name: "ui_asset_chunk",
          arguments: { part: 99 },
        });
        expect(badUiChunk.isError).toBe(true);

        const stateRes = await client.callTool({
          name: "session_state",
          arguments: {},
        });
        expect(
          Buffer.byteLength(JSON.stringify(stateRes), "utf8"),
        ).toBeLessThanOrEqual(MAX_KERNEL_PAYLOAD_BYTES);
        const statePayload = stateRes.structuredContent as { model: WikiModel };
        expect(statePayload.model.mode).toBe("wiki");
        expect(statePayload.model.orderedPaths).toEqual([
          "index.md",
          "docs/large.md",
        ]);

        // Read >64 KiB page -> chunked descriptor + chunk reassembly
        const readLarge = await client.callTool({
          name: "read_page",
          arguments: { path: "docs/large.md" },
        });
        expect(readLarge.isError).not.toBe(true);
        expect(
          Buffer.byteLength(JSON.stringify(readLarge), "utf8"),
        ).toBeLessThanOrEqual(MAX_KERNEL_PAYLOAD_BYTES);
        const descriptor = readLarge.structuredContent as WikiPageContent;
        expect(descriptor.chunked).toBe(true);
        expect(descriptor.contentMeta?.count).toBeGreaterThan(1);

        const parts: string[] = [];
        for (
          let part = 0;
          part < (descriptor.contentMeta?.count ?? 0);
          part += 1
        ) {
          const chunkRes = await client.callTool({
            name: "read_page_chunk",
            arguments: {
              path: "docs/large.md",
              part,
            },
          });
          expect(chunkRes.isError).not.toBe(true);
          const chunk = chunkRes.structuredContent as { dataBase64: string };
          parts.push(chunk.dataBase64);
        }
        expect(decodeUtf8Chunks(parts)).toBe(largePage);

        // Search (with and without explicit limit)
        const searchRes = await client.callTool({
          name: "search_wiki",
          arguments: { query: "END_MARKER", limit: 5 },
        });
        expect(searchRes.isError).not.toBe(true);
        expect(searchRes.structuredContent).toMatchObject({
          total: 1,
          hits: [{ path: "docs/large.md" }],
        });
        const searchDefaultLimit = await client.callTool({
          name: "search_wiki",
          arguments: { query: "END_MARKER" },
        });
        expect(searchDefaultLimit.isError).not.toBe(true);

        // Navigate (with and without fragment)
        const navRes = await client.callTool({
          name: "navigate_page",
          arguments: { fromPath: "index.md", href: "docs/large.md#details" },
        });
        expect(navRes.isError).not.toBe(true);
        const navNoAnchor = await client.callTool({
          name: "navigate_page",
          arguments: { fromPath: "index.md", href: "docs/large.md" },
        });
        expect(navNoAnchor.isError).not.toBe(true);

        // Update page in multi-page wiki and save
        const updRes = await client.callTool({
          name: "update_page",
          arguments: {
            path: "index.md",
            content: "# Home Updated\nUpdated via MCP.\n",
            expectedRevision: 0,
          },
        });
        expect(updRes.isError).not.toBe(true);
        expect(session.model.dirty).toBe(true);
        expect(session.model.revision).toBe(1);
        const readUpdated = await client.callTool({
          name: "read_page",
          arguments: { path: "index.md" },
        });
        expect(readUpdated.isError).not.toBe(true);
        expect(
          (readUpdated.structuredContent as WikiPageContent).bodyContent,
        ).toContain("Updated via MCP.");

        // Updating a missing page is rejected
        const missingUpd = await client.callTool({
          name: "update_page",
          arguments: {
            path: "docs/does-not-exist.md",
            content: "# Nope\n",
            expectedRevision: 1,
          },
        });
        expect(missingUpd.isError).toBe(true);

        // Save multi-page wiki
        const saveWikiRes = await client.callTool({
          name: "save",
          arguments: {},
        });
        expect(saveWikiRes.isError).not.toBe(true);
        expect(saveWikiRes.structuredContent).toMatchObject({
          status: "saved",
          bundleCid: SAVED_CID,
        });

        // View state + citations + budget guard
        const setVs = await client.callTool({
          name: "set_view_state",
          arguments: {
            state: { activePage: "docs/large.md", activeAnchor: "details" },
          },
        });
        expect(setVs.isError).not.toBe(true);

        const setCit = await client.callTool({
          name: "set_citations",
          arguments: {
            citations: [
              { locator: "page:docs/large.md#heading:details", ref: 1 },
            ],
            panelOpen: true,
          },
        });
        expect(setCit.isError).not.toBe(true);

        // Oversized citation rejected by session payload budget guard
        const hugeCit = await client.callTool({
          name: "set_citations",
          arguments: {
            citations: [
              {
                locator: "page:docs/large.md",
                excerpt: "x".repeat(40 * 1024),
              },
            ],
          },
        });
        expect(hugeCit.isError).toBe(true);
      } finally {
        await client.close();
        await session.close();
      }
    });

    it("blocks mutations and save in readOnly mode", async () => {
      const mdTypeCid = (await encodeSchema(markdownBundleType)).cid.toString();
      const bundles = new Map<string, ViewerBundleReader>([
        [
          SINGLE_CID,
          createMemoryBundleReader({
            cid: SINGLE_CID,
            typeCid: mdTypeCid,
            type: markdownBundleType,
            entry: "README.md",
            title: "Readonly Doc",
            files: { "README.md": "# Readonly\n" },
          }),
        ],
      ]);
      const session = await createEditableViewerSession({
        viewer: createWikiViewerDefinition({ readAsset: createStubUiAssets() }),
        storage: createMemoryStorage(bundles),
        bundleCid: SINGLE_CID,
        readOnly: true,
      });
      await expect(
        session.apply("update_page", { path: "README.md", content: "# No\n" }),
      ).rejects.toThrow(/read-only/i);
      await expect(session.save()).rejects.toThrow(/read-only/i);
      expect(new RevisionConflictError(0, 1).code).toBe("REVISION_CONFLICT");
      await session.close();
    });

    it("validates wiki.yaml manifest variants, safe paths, chunk store eviction, and load edge cases", async () => {
      expect(() => parseWikiManifest(null)).toThrow(/mapping object/i);
      expect(() => parseWikiManifest({ home: "index.md", nav: [] })).toThrow(
        /title/i,
      );
      expect(() => parseWikiManifest({ title: "T", nav: [] })).toThrow(/home/i);
      expect(() => parseWikiManifest({ title: "T", home: "a.md" })).toThrow(
        /nav/i,
      );
      expect(() =>
        parseWikiManifest({ title: "T", home: "a.md", nav: [null] }),
      ).toThrow(/object/i);
      expect(() =>
        parseWikiManifest({ title: "T", home: "a.md", nav: [{ items: [] }] }),
      ).toThrow(/group/i);
      expect(() =>
        parseWikiManifest({ title: "T", home: "a.md", nav: [{ group: "G" }] }),
      ).toThrow(/items/i);
      expect(() =>
        parseWikiManifest({
          title: "T",
          home: "a.md",
          nav: [{ group: "G", items: [{}] }],
        }),
      ).toThrow(/missing 'path'/i);
      expect(() =>
        parseWikiManifest({
          title: "T",
          home: "a.md",
          nav: [{ group: "G", items: [123] }],
        }),
      ).toThrow(/invalid nav item/i);

      const parsed = parseWikiManifest({
        title: "  My Wiki ",
        description: " Desc ",
        home: "index.md",
        nav: [
          {
            title: "Alias Group",
            items: ["index.md", { path: "b.md", title: "B" }],
          },
        ],
      });
      expect(parsed.nav[0]?.group).toBe("Alias Group");
      expect(parsed.nav[0]?.items).toEqual([
        { path: "index.md" },
        { path: "b.md", title: "B" },
      ]);

      expect(() => validateSafeBundlePath("", "p")).toThrow();
      expect(() => validateSafeBundlePath("a\0b", "p")).toThrow();
      expect(() => validateSafeBundlePath("a\\b", "p")).toThrow();
      expect(() => validateSafeBundlePath("/abs", "p")).toThrow();
      expect(() => validateSafeBundlePath("C:foo", "p")).toThrow();
      expect(() => validateSafeBundlePath("a/../b", "p")).toThrow();
      expect(() => validateSafeBundlePath(".", "p")).toThrow();
      expect(isMarkdownPath("doc.markdown")).toBe(true);
      expect(isYamlPath("wiki.yml")).toBe(true);

      // ChunkStore cache hit, eviction, errors, and clear
      const store = new WikiPageChunkStore({ maxEntries: 2, chunkBytes: 8 });
      const first = store.put("a.md", 0, "hello world 12345");
      expect(store.put("a.md", 0, "hello world 12345")).toBe(first);
      store.put("b.md", 0, "second");
      store.put("c.md", 0, "third");
      expect(() => store.readPart(first.contentKey, 0)).toThrow(
        /Unknown or expired/i,
      );
      const cEntry = store.put("c.md", 0, "third");
      expect(store.readPart(cEntry.contentKey, 0).part).toBe(0);
      expect(() => store.readPart(cEntry.contentKey, 99)).toThrow(
        /out of range/i,
      );
      store.clear();

      // loadWikiBundle edge cases: unsupported entry, missing home, duplicate nav, missing nav item, filename title fallback
      const mdTypeCid = (await encodeSchema(markdownBundleType)).cid.toString();
      const wikiTypeCid = (await encodeSchema(wikiBundleType)).cid.toString();
      await expect(
        loadWikiBundle(
          createMemoryBundleReader({
            cid: SINGLE_CID,
            typeCid: mdTypeCid,
            type: { ...markdownBundleType, contentType: "text/plain" },
            entry: "data.txt",
            title: "Unsupported",
            files: { "data.txt": "plain" },
          }),
        ),
      ).rejects.toThrow(/Unsupported entry file/i);

      await expect(
        loadWikiBundle(
          createMemoryBundleReader({
            cid: WIKI_CID,
            typeCid: wikiTypeCid,
            type: wikiBundleType,
            entry: "wiki.yaml",
            title: "Missing Home",
            files: {
              "wiki.yaml": "title: W\nhome: missing.md\nnav: []\n",
            },
          }),
        ),
      ).rejects.toThrow(/home page does not exist/i);

      await expect(
        loadWikiBundle(
          createMemoryBundleReader({
            cid: WIKI_CID,
            typeCid: wikiTypeCid,
            type: wikiBundleType,
            entry: "wiki.yaml",
            title: "Dup Nav",
            files: {
              "wiki.yaml":
                "title: W\nhome: index.md\nnav:\n  - group: G\n    items:\n      - index.md\n      - index.md\n",
              "index.md": "# Hi\n",
            },
          }),
        ),
      ).rejects.toThrow(/Duplicate page path/i);

      await expect(
        loadWikiBundle(
          createMemoryBundleReader({
            cid: WIKI_CID,
            typeCid: wikiTypeCid,
            type: wikiBundleType,
            entry: "wiki.yaml",
            title: "Missing Nav",
            files: {
              "wiki.yaml":
                "title: W\nhome: index.md\nnav:\n  - group: G\n    items:\n      - index.md\n      - missing.md\n",
              "index.md": "# Hi\n",
            },
          }),
        ),
      ).rejects.toThrow(/does not exist in bundle/i);

      const fallbackModel = await loadWikiBundle(
        createMemoryBundleReader({
          cid: SINGLE_CID,
          typeCid: mdTypeCid,
          type: markdownBundleType,
          entry: "my_plain-doc.md",
          title: "",
          files: { "my_plain-doc.md": "Just text, no H1." },
        }),
      );
      expect(fallbackModel.title).toBe("my plain doc");
      const loaded = getLoadedWiki(fallbackModel);
      expect(() => readPageChunk(loaded, "missing.md", 0)).toThrow(
        /not found/i,
      );
      expect(() => readPageChunk(loaded, "my_plain-doc.md", 99)).toThrow(
        /out of range/i,
      );
      expect(() =>
        getLoadedWiki({ ...fallbackModel, snapshotKey: "missing" }),
      ).toThrow(/unavailable/i);

      // ChunkStore default options
      const defaultStore = new WikiPageChunkStore();
      const defEntry = defaultStore.put("x.md", 0, "abc");
      expect(defaultStore.readPart(defEntry.contentKey, 0).part).toBe(0);
    });

    it("WI95: keeps mode='wiki' and protects wiki.yaml for a one-page wiki.yaml bundle", async () => {
      const wikiTypeCid = (await encodeSchema(wikiBundleType)).cid.toString();
      const bundles = new Map<string, ViewerBundleReader>([
        [
          WIKI_CID,
          createMemoryBundleReader({
            cid: WIKI_CID,
            typeCid: wikiTypeCid,
            type: wikiBundleType,
            entry: "wiki.yaml",
            title: "Solo Wiki",
            files: {
              "wiki.yaml": [
                "title: Solo Wiki",
                "home: index.md",
                "nav:",
                "  - group: Main",
                "    items:",
                "      - index.md",
              ].join("\n"),
              "index.md": "# Solo Page\nOnly one page.\n",
            },
          }),
        ],
      ]);
      const storage = createMemoryStorage(bundles);
      const session = await createEditableViewerSession({
        viewer: createWikiViewerDefinition({ readAsset: createStubUiAssets() }),
        storage,
        bundleCid: WIKI_CID,
        readOnly: false,
      });
      try {
        expect(session.model.mode).toBe("wiki");
        expect(Object.keys(session.model.pages)).toEqual(["index.md"]);
        await expect(
          session.apply("update_page", {
            path: "wiki.yaml",
            content: "title: Hacked\n",
            expectedRevision: 0,
          }),
        ).rejects.toThrow(/wiki\.yaml/i);
        await session.apply("update_page", {
          path: "index.md",
          content: "# Solo Page\nUpdated.\n",
          expectedRevision: 0,
        });
        const saved = await session.save();
        expect(saved.status).toBe("saved");
        expect(storage.lastPatch?.["index.md"]).toBeInstanceOf(Uint8Array);
        expect(storage.lastPatch?.["wiki.yaml"]).toBeUndefined();
      } finally {
        await session.close();
      }
    });

    it("WI96: accepts extensionless README typed text/markdown (including parameters) and rejects text/plain", async () => {
      const mdTypeCid = (await encodeSchema(markdownBundleType)).cid.toString();
      const parameterizedMdType = {
        ...markdownBundleType,
        contentType: "text/markdown; charset=utf-8",
      };
      const plainTextType = {
        ...markdownBundleType,
        contentType: "text/plain",
      };

      // Extensionless README with text/markdown loads, edits, and saves in single mode
      const bundles = new Map<string, ViewerBundleReader>([
        [
          SINGLE_CID,
          createMemoryBundleReader({
            cid: SINGLE_CID,
            typeCid: mdTypeCid,
            type: markdownBundleType,
            entry: "README",
            title: "Extensionless Doc",
            files: { README: "# Extensionless\nInitial body.\n" },
          }),
        ],
      ]);
      const storage = createMemoryStorage(bundles);
      const session = await createEditableViewerSession({
        viewer: createWikiViewerDefinition({ readAsset: createStubUiAssets() }),
        storage,
        bundleCid: SINGLE_CID,
        readOnly: false,
      });
      try {
        expect(session.model.mode).toBe("single");
        expect(session.model.entryPath).toBe("README");
        expect(session.model.initialPage?.bodyContent).toContain(
          "Initial body.",
        );
        await session.apply("update_page", {
          path: "README",
          content: "# Extensionless\nUpdated body.\n",
          expectedRevision: 0,
        });
        const saved = await session.save();
        expect(saved.status).toBe("saved");
        expect(storage.lastPatch?.README).toBeInstanceOf(Uint8Array);
      } finally {
        await session.close();
      }

      // Extensionless README with parameterized text/markdown; charset=utf-8 also loads
      const paramModel = await loadWikiBundle(
        createMemoryBundleReader({
          cid: SINGLE_CID,
          typeCid: mdTypeCid,
          type: parameterizedMdType,
          entry: "README",
          title: "Parameterized Doc",
          files: { README: "# Parameterized\n" },
        }),
      );
      expect(paramModel.mode).toBe("single");
      expect(paramModel.entryPath).toBe("README");

      // Extensionless README with text/plain is still rejected
      await expect(
        loadWikiBundle(
          createMemoryBundleReader({
            cid: SINGLE_CID,
            typeCid: mdTypeCid,
            type: plainTextType,
            entry: "README",
            title: "Plain Text",
            files: { README: "not markdown" },
          }),
        ),
      ).rejects.toThrow(/Unsupported entry file/i);
    });
  },
);
