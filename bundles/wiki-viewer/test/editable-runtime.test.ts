import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { KernelClient } from "@ipab/kernel-client";
import type { ViewerBundleReader } from "@ipab/viewer-sdk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { markdownBundleType } from "../src/server/app.js";
import {
  createEditableViewerMcpServer,
  createEditableViewerSession,
  createKernelEditableStorage,
  defineEditableViewer,
  parseEditableViewerInput,
  RevisionConflictError,
  stripIpabHostMarkers,
  type EditableViewerStorage,
} from "../src/server/editable-runtime.js";

const CID_A = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const CID_B = "bafybeihkoviema7g3gxyt6la7vd5ho32ictqbilu3wnlo3rs7ewhnp7lly";
const TYPE_CID = "bafyreihk63sxspuih6x46jbiouv44ludzpgfpnevu3zegrfifjrnaz5fci";

function makeStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function makeReader(
  cid: string,
  files: Record<string, string>,
  typeCid = TYPE_CID,
): ViewerBundleReader {
  const encoded = new Map<string, Uint8Array>(
    Object.entries(files).map(([k, v]) => [k, new TextEncoder().encode(v)]),
  );
  return {
    cid,
    typeCid,
    type: markdownBundleType,
    files: [...encoded.keys()].sort(),
    manifest: {
      entry: "doc.md",
      type: ".bundle-type.yaml",
      title: "Test Doc",
      description: "Desc",
    },
    readFile: (path) => {
      const bytes = encoded.get(path);
      if (!bytes) throw new Error(`Missing ${path}`);
      return Promise.resolve(makeStream(bytes));
    },
  };
}

function makeViewer(
  opts: { withSave?: boolean; withViewState?: boolean } = {},
) {
  const { withSave = true, withViewState = true } = opts;
  return defineEditableViewer({
    name: "test-viewer",
    version: "1.0.0",
    model: z.object({ text: z.string() }),
    codecs: [
      {
        type: markdownBundleType,
        load: () => ({ text: "initial" }),
        ...(withSave
          ? {
              save: (model) => ({
                files: {
                  "doc.md": new TextEncoder().encode(
                    (model as { text: string }).text,
                  ),
                },
                previewPath: "doc.md",
              }),
            }
          : {}),
      },
    ],
    queries: {
      echo: {
        description: "Echo text",
        input: z.object({ prefix: z.string() }).strict(),
        execute: (model, input) => {
          const text = (model as { text: string }).text;
          return {
            content: [{ type: "text", text: `${input.prefix}:${text}` }],
            structuredContent: { value: `${input.prefix}:${text}` },
          };
        },
      },
    },
    operators: {
      set_text: {
        description: "Set text",
        input: z
          .object({
            text: z.string(),
            expectedRevision: z.number().int().nonnegative().optional(),
            withResult: z.boolean().optional(),
          })
          .strict(),
        apply: (_prev, input) => ({
          model: { text: input.text },
          ...(input.withResult
            ? {
                result: {
                  content: [{ type: "text", text: "custom" }],
                  structuredContent: { custom: true },
                },
              }
            : {}),
        }),
      },
    },
    ...(withViewState
      ? {
          viewState: {
            description: "Scroll state",
            schema: z.object({ page: z.string() }).strict(),
            initial: () => ({ page: "home" }),
          },
        }
      : {}),
    views: [
      {
        resourceUri: "ui://test/viewer",
        name: "Test View",
        entry: "resources/mcp/viewer.html",
      },
    ],
  });
}

describe("editable-runtime", { tags: ["unit"] }, () => {
  it("strips --ipab-* host markers and parses bundleCid", () => {
    expect(
      stripIpabHostMarkers(["--ipab-host=1", "--ipab-mode", CID_A]),
    ).toEqual([CID_A]);
    expect(parseEditableViewerInput(["--ipab-session=abc", CID_A])).toEqual({
      bundleCid: CID_A,
    });
  });

  it("handles full session lifecycle, CAS, save, loadBundle, citations, viewState, and close", async () => {
    const readerA = makeReader(CID_A, { "doc.md": "initial" });
    const readerB = makeReader(CID_B, { "doc.md": "updated" });
    const saveMock = vi.fn().mockResolvedValue(CID_B);
    const storage: EditableViewerStorage = {
      open: (cid) => Promise.resolve(cid === CID_B ? readerB : readerA),
      save: saveMock,
    };

    const viewer = makeViewer();
    const session = await createEditableViewerSession({
      viewer,
      bundleCid: CID_A,
      storage,
    });

    const events: number[] = [];
    const unsubscribe = session.subscribe((s) => events.push(s.meta.revision));

    expect(session.bundle.cid).toBe(CID_A);
    expect(session.model).toEqual({ text: "initial" });
    expect(session.bundleCid).toBe(CID_A);
    expect(session.confirmedCid).toBe(CID_A);
    expect(session.revision).toBe(0);
    expect(session.dirty).toBe(false);
    expect(session.readOnly).toBe(false);
    expect(session.status).toBe("open");

    // Unchanged save
    expect(await session.save()).toEqual({
      status: "unchanged",
      bundleCid: CID_A,
      revision: 0,
    });

    // No-op apply does not bump revision
    const noop = await session.apply("set_text", { text: "initial" });
    expect(noop.revision).toBe(0);
    expect(session.dirty).toBe(false);

    // Real edit bumps revision
    const edited = await session.apply("set_text", {
      text: "changed",
      expectedRevision: 0,
    });
    expect(edited.revision).toBe(1);
    expect(session.dirty).toBe(true);

    // RevisionConflictError
    await expect(
      session.apply("set_text", { text: "stale", expectedRevision: 0 }),
    ).rejects.toBeInstanceOf(RevisionConflictError);

    // Unknown operator / query
    await expect(session.apply("missing_op", {})).rejects.toThrow(
      "Unknown operator",
    );
    await expect(session.query("missing_q", {})).rejects.toThrow(
      "Unknown query",
    );

    // loadBundle while dirty without force fails
    await expect(session.loadBundle(CID_B)).rejects.toThrow("unsaved edits");

    // Save commits new CID and clears dirty
    const saved = await session.save();
    expect(saved).toEqual({
      status: "saved",
      bundleCid: CID_B,
      revision: 1,
    });
    expect(session.dirty).toBe(false);
    expect(saveMock).toHaveBeenCalledTimes(1);

    // Citations & viewState
    const withCites = session.setCitations({
      citations: [{ locator: "doc.md#intro", label: "Intro" }],
      panelOpen: true,
      picking: false,
      focus: 1,
      scroll: true,
    });
    expect(withCites.meta.citations?.citations?.[0]?.ref).toBe(1);

    // Oversized citations rejected
    expect(() =>
      session.setCitations({
        citations: [
          {
            locator: "doc.md#big",
            excerpt: "x".repeat(40_000),
          },
        ],
      }),
    ).toThrow("exceeds safe kernel payload budget");

    // Oversized viewState rejected
    expect(() => session.setViewState({ page: "p".repeat(40_000) })).toThrow(
      "exceeds safe kernel payload budget",
    );

    // loadBundle with force discards edits and resets citations
    await session.apply("set_text", { text: "temp" });
    const reloaded = await session.loadBundle(CID_A, { force: true });
    expect(reloaded.bundleCid).toBe(CID_A);
    expect(session.state().meta.citations).toBeNull();

    unsubscribe();
    await session.close();
    await session.close(); // idempotent
    expect(session.status).toBe("closed");
    await expect(session.query("echo", { prefix: "a" })).rejects.toThrow(
      "Viewer session is closed",
    );
    expect(events.length).toBeGreaterThan(0);
  });

  it("enforces readOnly, missing codec.save, missing viewState, and unsupported typeCid", async () => {
    const reader = makeReader(CID_A, { "doc.md": "initial" });
    const storage: EditableViewerStorage = {
      open: () => Promise.resolve(reader),
      save: () => Promise.resolve(CID_B),
    };

    const roSession = await createEditableViewerSession({
      viewer: makeViewer({ withSave: false, withViewState: false }),
      bundleCid: CID_A,
      storage,
      readOnly: true,
    });
    await expect(roSession.apply("set_text", { text: "nope" })).rejects.toThrow(
      "Read-only viewer session",
    );
    await expect(roSession.save()).rejects.toThrow("Read-only viewer session");
    expect(() => roSession.setViewState({ page: "x" })).toThrow(
      "does not declare viewState",
    );

    const noSaveSession = await createEditableViewerSession({
      viewer: makeViewer({ withSave: false, withViewState: false }),
      bundleCid: CID_A,
      storage,
    });
    await noSaveSession.apply("set_text", { text: "dirty" });
    await expect(noSaveSession.save()).rejects.toThrow(
      "does not support saving",
    );

    const badTypeStorage: EditableViewerStorage = {
      open: () => Promise.resolve(makeReader(CID_A, {}, CID_B)),
      save: () => Promise.resolve(CID_B),
    };
    await expect(
      createEditableViewerSession({
        viewer: makeViewer(),
        bundleCid: CID_A,
        storage: badTypeStorage,
      }),
    ).rejects.toThrow("Unsupported bundle type CID");
  });

  it("wires all MCP server tools including errors, custom results, citations, viewState, and readOnly", async () => {
    const readerA = makeReader(CID_A, { "doc.md": "initial" });
    const readerB = makeReader(CID_B, { "doc.md": "saved" });
    const storage: EditableViewerStorage = {
      open: (cid) => Promise.resolve(cid === CID_B ? readerB : readerA),
      save: () => Promise.resolve(CID_B),
    };
    const viewer = makeViewer();
    const session = await createEditableViewerSession({
      viewer,
      bundleCid: CID_A,
      storage,
    });
    const server = createEditableViewerMcpServer(viewer, session, {
      readAppAsset: () =>
        Promise.resolve(
          new TextEncoder().encode(
            "<!doctype html><html><body>ok</body></html>",
          ),
        ),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(ct);

    try {
      const listed = await client.listTools();
      const visibilityOf = (toolName: string) => {
        const found = listed.tools.find((t) => t.name === toolName);
        const ui = (
          found?._meta as { ui?: { visibility?: string[] } } | undefined
        )?.ui;
        return ui?.visibility;
      };
      // Write tools are Agent-only (visibility: ["model"]); app callers are denied by the host
      expect(visibilityOf("set_text")).toEqual(["model"]);
      expect(visibilityOf("save")).toEqual(["model"]);
      expect(visibilityOf("load_bundle")).toEqual(["model"]);
      expect(visibilityOf("set_citations")).toEqual(["model"]);
      // Read/view tools remain accessible to app callers (and model where applicable)
      expect(visibilityOf("session_state")).toEqual(["app"]);
      expect(visibilityOf("echo")).toEqual(["model", "app"]);
      expect(visibilityOf("set_view_state")).toEqual(["model", "app"]);

      const qOk = await client.callTool({
        name: "echo",
        arguments: { prefix: "hi" },
      });
      expect(qOk.isError).not.toBe(true);

      const qErr = await client.callTool({
        name: "echo",
        arguments: { prefix: 123 },
      });
      expect(qErr.isError).toBe(true);

      const opDefault = await client.callTool({
        name: "set_text",
        arguments: { text: "v1" },
      });
      expect(opDefault.isError).not.toBe(true);

      const opCustom = await client.callTool({
        name: "set_text",
        arguments: { text: "v2", withResult: true },
      });
      expect(opCustom.structuredContent).toEqual({ custom: true });

      const opConflict = await client.callTool({
        name: "set_text",
        arguments: { text: "v3", expectedRevision: 0 },
      });
      expect(opConflict.isError).toBe(true);

      const saveRes = await client.callTool({ name: "save", arguments: {} });
      expect(saveRes.isError).not.toBe(true);

      const citeRes = await client.callTool({
        name: "set_citations",
        arguments: {
          citations: [
            {
              locator: "doc.md#a",
              ref: 2,
              label: "A",
              kind: "heading",
              excerpt: "ex",
              region: { x: 0, y: 0, width: 10, height: 10, unit: "px" },
            },
          ],
          panelOpen: true,
          picking: true,
          focus: "doc.md#a",
          scroll: false,
        },
      });
      expect(citeRes.isError).not.toBe(true);

      const citeErr = await client.callTool({
        name: "set_citations",
        arguments: { invalid: true },
      });
      expect(citeErr.isError).toBe(true);

      const vsGet = await client.callTool({
        name: "get_view_state",
        arguments: {},
      });
      expect(vsGet.isError).not.toBe(true);

      const vsSet = await client.callTool({
        name: "set_view_state",
        arguments: { state: { page: "guide" } },
      });
      expect(vsSet.isError).not.toBe(true);

      const vsErr = await client.callTool({
        name: "set_view_state",
        arguments: { state: { bad: 1 } },
      });
      expect(vsErr.isError).toBe(true);

      const loadRes = await client.callTool({
        name: "load_bundle",
        arguments: { bundleCid: CID_A, force: true },
      });
      expect(loadRes.isError).not.toBe(true);

      const loadErr = await client.callTool({
        name: "load_bundle",
        arguments: { bundleCid: "not-a-cid" },
      });
      expect(loadErr.isError).toBe(true);

      const stRes = await client.callTool({
        name: "session_state",
        arguments: {},
      });
      expect(stRes.isError).not.toBe(true);

      const closeRes = await client.callTool({
        name: "session_close",
        arguments: {},
      });
      expect(closeRes.isError).not.toBe(true);

      const saveAfterClose = await client.callTool({
        name: "save",
        arguments: {},
      });
      expect(saveAfterClose.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("createKernelEditableStorage preserves unchanged files, deletes null entries, and updates manifest preview", async () => {
    const uploaded = new Map<string, Uint8Array>();
    let seq = 0;
    const mockClient = {
      uploadFile: vi.fn((bytes: Uint8Array) => {
        seq += 1;
        const cid = `cid-${String(seq)}`;
        uploaded.set(cid, bytes);
        return Promise.resolve({ cid });
      }),
      content: {
        commit: vi.fn(() => Promise.resolve({ headCid: CID_A })),
        inspect: vi.fn(() => Promise.resolve({ cid: CID_B })),
      },
    } as unknown as KernelClient;

    const storage = createKernelEditableStorage(mockClient);

    // .bundle.yaml with existing preview line
    const baseBundle1 = makeReader(CID_A, {
      ".bundle.yaml": "title: T\npreview: old.md\n",
      "keep.txt": "keep",
      "drop.txt": "drop",
    });
    const saved1 = await storage.save({
      baseCid: CID_A,
      baseBundle: baseBundle1,
      files: {
        "drop.txt": null,
        "new.md": new TextEncoder().encode("# New"),
      },
      previewPath: "new.md",
    });
    expect(saved1).toBe(CID_B);
    const yamlTexts1 = [...uploaded.values()].map((b) =>
      new TextDecoder().decode(b),
    );
    expect(yamlTexts1.some((t) => t.includes('preview: "new.md"'))).toBe(true);
    expect(yamlTexts1.some((t) => t === "keep")).toBe(true);
    expect(yamlTexts1.some((t) => t === "drop")).toBe(false);

    // ipab.yaml without existing preview line
    uploaded.clear();
    const baseBundle2 = makeReader(CID_A, {
      "ipab.yaml": "title: T\n",
    });
    await storage.save({
      baseCid: CID_A,
      baseBundle: baseBundle2,
      files: {},
      previewPath: "index.md",
    });
    const yamlTexts2 = [...uploaded.values()].map((b) =>
      new TextDecoder().decode(b),
    );
    expect(yamlTexts2.some((t) => t.includes('preview: "index.md"'))).toBe(
      true,
    );

    // Save with AbortSignal + manifest without trailing newline
    const ac = new AbortController();
    await storage.save({
      baseCid: CID_A,
      baseBundle: makeReader(CID_A, { ".bundle.yaml": "title: T" }),
      files: { "a.md": new TextEncoder().encode("# A") },
      previewPath: "a.md",
      signal: ac.signal,
    });

    // Minimal viewer without views/queries/operators/viewState description, with object initial viewState and signal
    const minimalViewer = defineEditableViewer({
      name: "minimal-viewer",
      version: "1.0.0",
      model: z.object({ text: z.string() }),
      codecs: [
        {
          type: markdownBundleType,
          load: () => ({ text: "hi" }),
        },
      ],
      viewState: {
        initial: { page: "home" },
        schema: {
          parse: (raw: unknown) => raw as { page: string },
        },
      },
    });
    const minSession = await createEditableViewerSession({
      viewer: minimalViewer,
      bundleCid: CID_A,
      storage: {
        open: () => Promise.resolve(makeReader(CID_A, {})),
        save: () => Promise.resolve(CID_B),
      },
      signal: ac.signal,
    });
    const minServer = createEditableViewerMcpServer(minimalViewer, minSession, {
      readAppAsset: () => Promise.resolve(new TextEncoder().encode("<html/>")),
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await minServer.connect(st);
    const client = new Client({ name: "min", version: "1.0.0" });
    await client.connect(ct);
    try {
      const stateRes = await client.callTool({
        name: "session_state",
        arguments: {},
      });
      expect(stateRes.isError).not.toBe(true);
      const vsRes = await client.callTool({
        name: "get_view_state",
        arguments: {},
      });
      expect(vsRes.isError).not.toBe(true);
    } finally {
      await client.close();
      await minServer.close();
      await minSession.close();
    }
  });
});
