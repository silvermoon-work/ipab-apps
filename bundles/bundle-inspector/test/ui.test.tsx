// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InspectorApp } from "../src/shared/InspectorApp.js";
import type {
  InspectRootResponse,
  InspectorClientPort,
  ListChildrenResponse,
  ReadSliceResponse,
} from "../src/shared/model.js";
import {
  createMcpInspectorClient,
  McpInspectorRoot,
} from "../src/web/mcp-view.js";

const connectMcpAppViewMock = vi.hoisted(() => vi.fn());
vi.mock("@ipab/mcp-apps-sdk/view", () => ({
  connectMcpAppView: connectMcpAppViewMock,
}));

(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let activeRoot: Root | null = null;
let activeContainer: HTMLElement | null = null;

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  activeContainer?.remove();
  activeContainer = null;
});

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mountInspector(
  client: InspectorClientPort,
  maxPreviewBytes?: number,
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  activeRoot = root;
  activeContainer = container;
  act(() => {
    root.render(
      maxPreviewBytes === undefined ? (
        <InspectorApp client={client} />
      ) : (
        <InspectorApp client={client} maxPreviewBytes={maxPreviewBytes} />
      ),
    );
  });
  await flush();
  return container;
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent.trim() === label,
  );
  if (!btn) {
    throw new Error(`Button not found: ${label}`);
  }
  return btn;
}

function findTreeItem(container: HTMLElement, text: string): HTMLElement {
  const item = Array.from(
    container.querySelectorAll<HTMLElement>('[role="treeitem"]'),
  ).find((el) => el.textContent.includes(text));
  if (!item) {
    throw new Error(`Treeitem not found: ${text}`);
  }
  return item;
}

async function click(el: HTMLElement): Promise<void> {
  act(() => {
    el.click();
  });
  await flush();
}

async function keyDown(el: HTMLElement, key: string): Promise<void> {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  await flush();
}

const SAMPLE_CID =
  "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

function makeBundleRoot(
  overrides: Partial<InspectRootResponse> = {},
): InspectRootResponse {
  return {
    rootCid: SAMPLE_CID,
    kind: "bundle",
    readOnly: true,
    size: null,
    entries: "5",
    title: "Sample Bundle",
    description: "Read-only bundle description",
    entry: "index.html",
    type: "demo.v1",
    typeCid: "bafybeitype1",
    manifestCid: "bafybeimanifest1",
    preview: null,
    manifestDiagnostic: { status: "valid", message: null },
    ...overrides,
  };
}

function makeSlice(
  overrides: Partial<ReadSliceResponse> = {},
): ReadSliceResponse {
  return {
    rootCid: SAMPLE_CID,
    path: "data.json",
    cid: "bafkreifile1",
    kind: "file",
    offset: 0,
    requestedLength: 16384,
    actualLength: 11,
    totalLength: 11,
    encoding: "utf-8",
    text: '{"k":"val"}',
    dataBase64: Buffer.from('{"k":"val"}').toString("base64"),
    hexPreview: null,
    truncated: false,
    nextOffset: null,
    ...overrides,
  };
}

describe("InspectorApp UI", { tags: ["unit", "mock"] }, () => {
  it.each([
    {
      source: "direct",
      name: "good.yaml",
      text: "--- [1, 2, 3]",
      mode: "yaml",
    },
    {
      source: "directory",
      name: "good.yaml",
      text: "--- [1, 2, 3]",
      mode: "yaml",
    },
    { source: "direct", name: "bad.yaml", text: "--- [1, 2,", mode: "invalid" },
    {
      source: "directory",
      name: "bad.yaml",
      text: "--- [1, 2,",
      mode: "invalid",
    },
    {
      source: "direct",
      name: "notes.txt",
      text: "--- [1, 2, 3]",
      mode: "text",
    },
    { source: "direct", name: "", text: "--- [1, 2, 3]", mode: "text" },
  ])(
    "previews $name from $source using the same structured-mode rules",
    async ({ source, name, text, mode }) => {
      const path = source === "directory" ? name : "";
      const readSlice = vi.fn(() => Promise.resolve(makeSlice({ path, text })));
      const container = await mountInspector({
        inspectRoot: () =>
          Promise.resolve(
            makeBundleRoot(
              source === "directory"
                ? { kind: "directory" }
                : { kind: "file", ...(name ? { targetName: name } : {}) },
            ),
          ),
        listChildren: () =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            path: "",
            cid: SAMPLE_CID,
            entries: [{ name, path, cid: "bafkreifile1", kind: "file" }],
            hasMore: false,
            nextCursor: null,
          }),
        readSlice,
      });

      if (source === "directory") {
        await click(findTreeItem(container, name));
      }

      expect(
        container.querySelector(".bi-preview-title code")?.textContent,
      ).toBe(name || "/");
      expect(readSlice).toHaveBeenCalledWith({
        path,
        offset: 0,
        length: 16384,
      });
      const code = container.querySelector('[data-testid="preview-code"]');
      expect(code?.textContent).toBe(text);
      expect(container.querySelector("textarea, [contenteditable]")).toBeNull();

      if (mode === "yaml") {
        expect(findButton(container, "Formatted").classList).toContain(
          "is-active",
        );
        const formatted = code?.textContent;
        expect(formatted).toContain("[1, 2, 3]");
        await click(findButton(container, "Raw"));
        expect(findButton(container, "Raw").classList).toContain("is-active");
        expect(code?.textContent).toBe(text);
        await click(findButton(container, "Formatted"));
        expect(findButton(container, "Formatted").classList).toContain(
          "is-active",
        );
        expect(code?.textContent).toBe(formatted);
      } else {
        expect(container.textContent).not.toContain("Formatted");
        expect(container.textContent).not.toContain("Raw");
      }
      if (mode === "invalid") {
        expect(container.textContent).toContain(
          'Showing plain text fallback (Unclosed flow sequence "[" starting on line 1.).',
        );
      } else {
        expect(container.textContent).not.toContain(
          "Showing plain text fallback",
        );
      }
    },
  );

  it("renders bundle metadata, tree navigation, JSON/YAML/HTML/binary/empty previews, and load-more cap", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const client: InspectorClientPort = {
      inspectRoot: vi.fn(() => Promise.resolve(makeBundleRoot())),
      listChildren: vi.fn(
        ({
          path = "",
          cursor,
        }: {
          readonly path?: string;
          readonly cursor?: string | null;
        }): Promise<ListChildrenResponse> => {
          if (path === "" && !cursor) {
            return Promise.resolve({
              rootCid: SAMPLE_CID,
              path: "",
              cid: SAMPLE_CID,
              entries: [
                {
                  name: "data.json",
                  path: "data.json",
                  cid: "baf1",
                  kind: "file",
                },
                {
                  name: "config.yaml",
                  path: "config.yaml",
                  cid: "baf2",
                  kind: "file",
                },
                {
                  name: "page.html",
                  path: "page.html",
                  cid: "baf3",
                  kind: "file",
                },
                {
                  name: "blob.bin",
                  path: "blob.bin",
                  cid: "baf4",
                  kind: "file",
                },
                {
                  name: "empty.txt",
                  path: "empty.txt",
                  cid: "baf5",
                  kind: "file",
                },
                { name: "sub", path: "sub", cid: "baf6", kind: "directory" },
              ],
              nextCursor: "sub",
              hasMore: true,
            });
          }
          if (path === "" && cursor === "sub") {
            return Promise.resolve({
              rootCid: SAMPLE_CID,
              path: "",
              cid: SAMPLE_CID,
              entries: [
                {
                  name: "large.txt",
                  path: "large.txt",
                  cid: "baf7",
                  kind: "file",
                },
              ],
              nextCursor: null,
              hasMore: false,
            });
          }
          return Promise.resolve({
            rootCid: SAMPLE_CID,
            path,
            cid: "baf6",
            entries: [
              {
                name: "bad.json",
                path: "sub/bad.json",
                cid: "baf8",
                kind: "file",
              },
            ],
            nextCursor: null,
            hasMore: false,
          });
        },
      ),
      readSlice: vi.fn(
        ({
          path = "",
          offset = 0,
        }: {
          readonly path?: string;
          readonly offset?: number;
        }): Promise<ReadSliceResponse> => {
          if (path === "data.json") {
            return Promise.resolve(makeSlice({ path, text: '{"a":1}' }));
          }
          if (path === "config.yaml") {
            return Promise.resolve(
              makeSlice({ path, text: "name: demo\ncount: 2\n" }),
            );
          }
          if (path === "page.html") {
            return Promise.resolve(
              makeSlice({
                path,
                text: "<script>window.__xss = 1;</script><b>hi</b>",
              }),
            );
          }
          if (path === "blob.bin") {
            return Promise.resolve(
              makeSlice({
                path,
                encoding: "binary",
                text: null,
                hexPreview: "00000000  89 50 4e 47  |.PNG|",
                actualLength: 4,
                totalLength: 4,
              }),
            );
          }
          if (path === "empty.txt") {
            return Promise.resolve(
              makeSlice({
                path,
                text: "",
                actualLength: 0,
                totalLength: 0,
              }),
            );
          }
          if (path === "sub/bad.json") {
            return Promise.resolve(makeSlice({ path, text: "{not json" }));
          }
          return Promise.resolve(
            makeSlice({
              path,
              offset,
              text: offset === 0 ? "0123456789" : "abcdefghij",
              actualLength: 10,
              totalLength: 50,
              truncated: true,
              nextOffset: offset + 10,
            }),
          );
        },
      ),
    };

    const container = await mountInspector(client, 20);
    expect(container.textContent).toContain("Sample Bundle");
    expect(
      container.querySelector('[data-testid="root-cid"]')?.textContent,
    ).toBe(SAMPLE_CID);

    // Copy CID
    await click(findButton(container, "Copy CID"));
    expect(writeText).toHaveBeenCalledWith(SAMPLE_CID);

    // JSON formatted & raw toggle
    await click(findTreeItem(container, "data.json"));
    expect(
      container.querySelector('[data-testid="preview-code"]')?.textContent,
    ).toContain('"a": 1');
    await click(findButton(container, "Raw"));
    expect(
      container.querySelector('[data-testid="preview-code"]')?.textContent,
    ).toBe('{"a":1}');
    await click(findButton(container, "Formatted"));

    // YAML
    await click(findTreeItem(container, "config.yaml"));
    expect(
      container.querySelector('[data-testid="preview-code"]')?.textContent,
    ).toContain("name: demo");

    // HTML strictly escaped (never injected as <script>)
    await click(findTreeItem(container, "page.html"));
    expect(container.textContent).toMatch(/escaped text/i);
    expect(
      container.querySelector('[data-testid="preview-code"]')?.textContent,
    ).toContain("<script>");
    expect(document.querySelector("script")).toBeNull();

    // Binary hex dump
    await click(findTreeItem(container, "blob.bin"));
    expect(container.textContent).toContain("00000000  89 50 4e 47");

    // Empty file
    await click(findTreeItem(container, "empty.txt"));
    expect(container.textContent).toContain("Empty file (0 bytes)");

    // Expand directory + keyboard nav + invalid JSON fallback
    const tree = container.querySelector<HTMLElement>('[role="tree"]')!;
    await click(findTreeItem(container, "sub"));
    await click(findTreeItem(container, "bad.json"));
    expect(container.textContent).toMatch(/Showing plain text fallback/i);

    await keyDown(tree, "ArrowUp");
    await keyDown(tree, "ArrowLeft");
    await keyDown(tree, "ArrowRight");
    await keyDown(tree, "ArrowDown");
    await keyDown(tree, "Enter");

    // Load more directory entries -> large.txt -> load more slice -> cap banner
    await click(findButton(container, "Load more entries"));
    await click(findTreeItem(container, "large.txt"));
    expect(
      container.querySelector('[data-testid="preview-code"]')?.textContent,
    ).toBe("0123456789");
    await click(findButton(container, "Load more"));
    expect(container.textContent).toMatch(/Preview limit reached/i);
  });

  it("renders corrupt manifest banner with raw preview toggle and handles errors with retry", async () => {
    let attempts = 0;
    const client: InspectorClientPort = {
      inspectRoot: vi.fn(() => {
        attempts++;
        if (attempts === 1) {
          return Promise.reject(new Error("Kernel unreachable"));
        }
        return Promise.resolve(
          makeBundleRoot({
            kind: "directory",
            title: null,
            description: null,
            entry: null,
            type: null,
            typeCid: null,
            manifestCid: null,
            manifestDiagnostic: {
              status: "corrupt",
              message: "Invalid YAML in .bundle.yaml",
              rawPreview: "title: [unterminated",
            },
          }),
        );
      }),
      listChildren: vi.fn(() =>
        Promise.resolve({
          rootCid: SAMPLE_CID,
          path: "",
          cid: SAMPLE_CID,
          entries: [],
          nextCursor: null,
          hasMore: false,
        }),
      ),
      readSlice: vi.fn(() => Promise.resolve(makeSlice())),
    };

    const container = await mountInspector(client);
    expect(container.textContent).toContain("Failed to inspect target");
    await click(findButton(container, "Retry"));

    expect(container.textContent).toContain("Invalid YAML in .bundle.yaml");
    expect(container.textContent).toContain("Empty directory");

    await click(findButton(container, "View raw .bundle.yaml"));
    expect(container.textContent).toContain("title: [unterminated");
    await click(findButton(container, "Hide raw .bundle.yaml"));
  });

  it("renders standalone raw block root directly in single-pane preview", async () => {
    const client: InspectorClientPort = {
      inspectRoot: vi.fn(() =>
        Promise.resolve(
          makeBundleRoot({
            kind: "block",
            size: "12",
            entries: null,
            title: null,
            description: null,
            entry: null,
            type: null,
            typeCid: null,
            manifestCid: null,
            manifestDiagnostic: {
              status: "missing",
              message: "Raw IPLD block.",
            },
          }),
        ),
      ),
      listChildren: vi.fn(),
      readSlice: vi.fn(() =>
        Promise.resolve(
          makeSlice({
            path: "",
            kind: "block",
            text: "hello block!",
            actualLength: 12,
            totalLength: 12,
          }),
        ),
      ),
    };

    const container = await mountInspector(client);
    expect(
      container.querySelector('[data-testid="preview-code"]')?.textContent,
    ).toBe("hello block!");
    expect(container.querySelector('[role="tree"]')).toBeNull();
  });

  it("WI111: preserves first 256 bytes for hex preview when late Load more detects binary", async () => {
    const firstChunkBytes = new Uint8Array(16_384).fill(0x41);
    const firstChunkText = "A".repeat(16_384);
    const client: InspectorClientPort = {
      inspectRoot: vi.fn(() => Promise.resolve(makeBundleRoot())),
      listChildren: vi.fn(() =>
        Promise.resolve({
          rootCid: SAMPLE_CID,
          path: "",
          cid: SAMPLE_CID,
          entries: [
            {
              name: "late-binary.txt",
              path: "late-binary.txt",
              cid: "bafkreilate",
              kind: "file" as const,
              size: "16385",
            },
            {
              name: "broken.yaml",
              path: "broken.yaml",
              cid: "bafkreibrokenyaml",
              kind: "file" as const,
              size: "4",
            },
          ],
          nextCursor: null,
          hasMore: false,
        }),
      ),
      readSlice: vi.fn((input: { path: string; offset?: number }) => {
        if (input.path === "broken.yaml") {
          return Promise.resolve(
            makeSlice({
              path: "broken.yaml",
              text: "a: [",
              dataBase64: Buffer.from("a: [").toString("base64"),
              actualLength: 4,
              totalLength: 4,
            }),
          );
        }
        if (input.offset === 0) {
          return Promise.resolve(
            makeSlice({
              path: "late-binary.txt",
              offset: 0,
              requestedLength: 16_384,
              actualLength: 16_384,
              totalLength: 16_385,
              encoding: "utf-8",
              text: firstChunkText,
              dataBase64: Buffer.from(firstChunkBytes).toString("base64"),
              hexPreview: null,
              truncated: true,
              nextOffset: 16_384,
            }),
          );
        }
        return Promise.resolve(
          makeSlice({
            path: "late-binary.txt",
            offset: 16_384,
            requestedLength: 16_384,
            actualLength: 1,
            totalLength: 16_385,
            encoding: "binary",
            text: null,
            dataBase64: Buffer.from([0x00]).toString("base64"),
            // Intentionally null to verify client retains first 256 bytes even without server hexPreview
            hexPreview: null,
            truncated: false,
            nextOffset: null,
          }),
        );
      }),
    };

    const container = await mountInspector(client);
    await click(findTreeItem(container, "late-binary.txt"));
    expect(
      container.querySelector('[data-testid="preview-code"]')?.textContent,
    ).toBe(firstChunkText);

    await click(findButton(container, "Load more"));
    const binaryEl = container.querySelector(".bi-hex");
    expect(binaryEl).not.toBeNull();
    expect(binaryEl?.textContent).not.toContain("(no bytes)");
    expect(binaryEl?.textContent).toContain(
      "00000000  41 41 41 41 41 41 41 41  41 41 41 41 41 41 41 41  |AAAAAAAAAAAAAAAA|",
    );
    expect(binaryEl?.textContent).toContain("000000f0");

    // WI110: malformed YAML falls back to plain text with fallback banner
    await click(findTreeItem(container, "broken.yaml"));
    expect(container.textContent).toMatch(/Showing plain text fallback/i);
    expect(
      container.querySelector('[data-testid="preview-code"]')?.textContent,
    ).toBe("a: [");
  });

  it("unwraps MCP tool results and surfaces tool errors in createMcpInspectorClient", async () => {
    const view = {
      callTool: vi
        .fn()
        .mockResolvedValueOnce({ structuredContent: makeBundleRoot() })
        .mockResolvedValueOnce({
          isError: true,
          structuredContent: { message: "NOT_FOUND: missing" },
        })
        .mockResolvedValueOnce({
          isError: true,
          content: [{ type: "text", text: "from content text" }],
        })
        .mockResolvedValueOnce({ isError: true })
        .mockResolvedValueOnce({}),
    };
    const mcpClient = createMcpInspectorClient(view);
    const root = await mcpClient.inspectRoot();
    expect(root.rootCid).toBe(SAMPLE_CID);
    await expect(
      mcpClient.listChildren({ path: "", cursor: null, limit: 10 }),
    ).rejects.toThrow("NOT_FOUND: missing");
    await expect(
      mcpClient.listChildren({ path: "", cursor: null, limit: 10 }),
    ).rejects.toThrow("from content text");
    await expect(
      mcpClient.listChildren({ path: "", cursor: null, limit: 10 }),
    ).rejects.toThrow("list_children failed.");
    await expect(
      mcpClient.readSlice({ path: "", offset: 0, length: 16 }),
    ).rejects.toThrow("returned no structuredContent");
  });

  it("supports keyboard tree navigation, directory refresh/error retry, and McpInspectorRoot connection states", async () => {
    let failNestedOnce = true;
    const client: InspectorClientPort = {
      inspectRoot: vi.fn(() => Promise.resolve(makeBundleRoot())),
      listChildren: vi.fn((req: { readonly path?: string }) => {
        if (req.path === "sub") {
          if (failNestedOnce) {
            failNestedOnce = false;
            return Promise.reject(new Error("nested directory failed"));
          }
          return Promise.resolve({
            rootCid: SAMPLE_CID,
            path: "sub",
            cid: "bafybeisub",
            entries: [
              {
                name: "leaf.txt",
                path: "sub/leaf.txt",
                cid: "bafkreileaf",
                kind: "file" as const,
                size: "2",
              },
            ],
            hasMore: false,
            nextCursor: null,
          });
        }
        return Promise.resolve({
          rootCid: SAMPLE_CID,
          path: "",
          cid: SAMPLE_CID,
          entries: [
            {
              name: "sub",
              path: "sub",
              cid: "bafybeisub",
              kind: "directory" as const,
              size: null,
            },
            {
              name: "a.txt",
              path: "a.txt",
              cid: "bafkreia",
              kind: "file" as const,
              size: "2",
            },
          ],
          hasMore: false,
          nextCursor: null,
        });
      }),
      readSlice: vi.fn((req: { readonly path?: string }) =>
        Promise.resolve({
          rootCid: SAMPLE_CID,
          path: req.path ?? "",
          cid: "bafkreia",
          kind: "file" as const,
          offset: 0,
          requestedLength: 2,
          actualLength: 2,
          totalLength: 2,
          truncated: false,
          dataBase64: btoa("hi"),
          encoding: "utf-8" as const,
          text: "hi",
          hexPreview: null,
          nextOffset: 2,
        }),
      ),
    };

    const container = await mountInspector(client);
    const tree = container.querySelector('[role="tree"]') as HTMLElement;
    expect(tree).not.toBeNull();

    // Keyboard navigation: ArrowDown, ArrowUp, ArrowRight (expand), ArrowLeft (collapse)
    act(() => {
      tree.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    act(() => {
      tree.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
    });
    act(() => {
      tree.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    await flush();
    expect(container.textContent).toContain("nested directory failed");

    // Click inline Retry on the failed nested directory
    const retryBtn = findButton(container, "Retry");
    expect(retryBtn).toBeDefined();
    act(() => {
      retryBtn.click();
    });
    await flush();
    expect(container.textContent).toContain("leaf.txt");

    // Collapse with ArrowLeft, then Refresh root
    act(() => {
      tree.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    await flush();
    const refreshBtn = findButton(container, "Refresh");
    expect(refreshBtn).toBeDefined();
    act(() => {
      refreshBtn.click();
    });
    await flush();

    // Root directory error + Retry, nested directory Load more, readSlice error + Retry, Formatted/Raw toggle
    let failRootList = true;
    let failSliceOnce = true;
    const edgeClient: InspectorClientPort = {
      inspectRoot: vi.fn(() => Promise.resolve(makeBundleRoot())),
      listChildren: vi.fn(
        (req: { readonly path?: string; readonly cursor?: string | null }) => {
          if (req.path === "") {
            if (failRootList) {
              failRootList = false;
              return Promise.reject(new Error("root list failed"));
            }
            return Promise.resolve({
              rootCid: SAMPLE_CID,
              path: "",
              cid: SAMPLE_CID,
              entries: [
                {
                  name: "nested",
                  path: "nested",
                  cid: "bafybeinested",
                  kind: "directory" as const,
                  size: null,
                },
                {
                  name: "data.json",
                  path: "data.json",
                  cid: "bafkreidata",
                  kind: "file" as const,
                  size: "12",
                },
              ],
              hasMore: false,
              nextCursor: null,
            });
          }
          if (req.cursor === "p2") {
            return Promise.resolve({
              rootCid: SAMPLE_CID,
              path: "nested",
              cid: "bafybeinested",
              entries: [
                {
                  name: "two.txt",
                  path: "nested/two.txt",
                  cid: "bafkreitwo",
                  kind: "file" as const,
                  size: "3",
                },
              ],
              hasMore: false,
              nextCursor: null,
            });
          }
          return Promise.resolve({
            rootCid: SAMPLE_CID,
            path: "nested",
            cid: "bafybeinested",
            entries: [
              {
                name: "one.txt",
                path: "nested/one.txt",
                cid: "bafkreione",
                kind: "file" as const,
                size: "3",
              },
            ],
            hasMore: true,
            nextCursor: "p2",
          });
        },
      ),
      readSlice: vi.fn((req: { readonly path?: string }) => {
        if (failSliceOnce) {
          failSliceOnce = false;
          return Promise.reject(new Error("slice read failed"));
        }
        return Promise.resolve(
          makeSlice({
            path: req.path ?? "data.json",
            text: '{"a":1}',
            actualLength: 7,
            totalLength: 7,
          }),
        );
      }),
    };

    const edgeContainer = await mountInspector(edgeClient);
    expect(edgeContainer.textContent).toContain("root list failed");
    await click(findButton(edgeContainer, "Retry"));
    expect(edgeContainer.textContent).toContain("nested");

    // Expand nested directory and click its "Load more"
    await click(findTreeItem(edgeContainer, "nested"));
    expect(edgeContainer.textContent).toContain("one.txt");
    await click(findButton(edgeContainer, "Load more"));
    expect(edgeContainer.textContent).toContain("two.txt");

    // Select data.json -> readSlice error -> Retry -> toggle Raw & Formatted
    await click(findTreeItem(edgeContainer, "data.json"));
    expect(edgeContainer.textContent).toContain("slice read failed");
    await click(findButton(edgeContainer, "Retry"));
    expect(edgeContainer.textContent).toContain('"a": 1');
    await click(findButton(edgeContainer, "Raw"));
    expect(edgeContainer.textContent).toContain('{"a":1}');
    await click(findButton(edgeContainer, "Formatted"));

    // McpInspectorRoot: connection error then successful connection
    const mountMcpRoot = async (): Promise<HTMLElement> => {
      if (activeRoot) {
        act(() => {
          activeRoot?.unmount();
        });
        activeRoot = null;
      }
      activeContainer?.remove();
      const el = document.createElement("div");
      document.body.appendChild(el);
      const r = createRoot(el);
      activeRoot = r;
      activeContainer = el;
      act(() => {
        r.render(<McpInspectorRoot />);
      });
      await flush();
      return el;
    };

    connectMcpAppViewMock.mockRejectedValueOnce(new Error("bridge closed"));
    const errEl = await mountMcpRoot();
    expect(errEl.textContent).toContain("Connection failed");
    expect(errEl.textContent).toContain("bridge closed");

    connectMcpAppViewMock.mockResolvedValueOnce({
      callTool: vi.fn(() =>
        Promise.resolve({
          structuredContent: makeBundleRoot({ kind: "block" }),
        }),
      ),
    });
    const okEl = await mountMcpRoot();
    expect(okEl.textContent).toContain("block");
  });
});
