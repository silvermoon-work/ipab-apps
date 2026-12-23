// @vitest-environment jsdom
import {
  bootViewer,
  mountViewerSelection,
  type McpAppHostContext,
  type ViewerRuntime,
  type ViewerSelectionController,
  type ViewerSessionState,
} from "@ipab/viewer-sdk/view";
import type * as ViewerSdk from "@ipab/viewer-sdk/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebAppModel } from "../src/shared/model.js";
import { encodeBytesToBase64, sha256Hex } from "../src/shared/chunking.js";
import { bootWebApp, mountWebApp, mountWebAppView } from "../src/web/view.js";
import { CID } from "./fixtures.js";

const selectionState = vi.hoisted(() => ({
  current: undefined as ViewerSelectionController | undefined,
}));

vi.mock("@ipab/viewer-sdk/view", async (importOriginal) => {
  const actual = await importOriginal<typeof ViewerSdk>();
  return {
    ...actual,
    bootViewer: vi.fn(),
    mountViewerSelection: vi.fn(
      (...args: Parameters<typeof actual.mountViewerSelection>) => {
        const selection = actual.mountViewerSelection(...args);
        selectionState.current = selection;
        return selection;
      },
    ),
  };
});

const SAMPLE_MODEL: WebAppModel = {
  bundleCid: CID,
  descriptor: {
    version: 1,
    title: "<script>Not HTML</script>",
    entry: "web/index.html",
  },
  assets: [
    {
      path: "web/index.html",
      mimeType: "text/html; charset=utf-8",
      encoding: "utf8",
      content: "<!doctype html><html><body><h1>Home</h1></body></html>",
      sizeBytes: 54,
    },
    {
      path: "web/pages/about.html",
      mimeType: "text/html; charset=utf-8",
      encoding: "utf8",
      content: "<!doctype html><html><body><h1>About</h1></body></html>",
      sizeBytes: 55,
    },
  ],
  totalBytes: 109,
};

function createRuntime() {
  let state: ViewerSessionState<WebAppModel> = {
    model: SAMPLE_MODEL,
    meta: {
      revision: 0,
      bundleCid: CID,
      readOnly: true,
      status: "open",
      bundle: { cid: CID, typeCid: CID },
    },
  };
  const listeners = new Set<(next: ViewerSessionState<WebAppModel>) => void>();
  const hostListeners = new Set<(context: McpAppHostContext) => void>();
  const scheduleModelContext = vi.fn(() => Promise.resolve());
  const setViewState = vi.fn((nextViewState: unknown) => {
    state = {
      ...state,
      meta: {
        ...state.meta,
        viewState: nextViewState,
        viewStateSeq: (state.meta.viewStateSeq ?? 0) + 1,
      },
    };
    for (const listener of listeners) listener(state);
    return Promise.resolve(state);
  });
  const runtime: ViewerRuntime<WebAppModel> = {
    get current() {
      return state;
    },
    hostContext: { theme: "dark" },
    scheduleModelContext,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeHostContext(listener) {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    sendMessage: vi.fn(() => Promise.resolve()),
    createEmbeddedSessionHostBridge() {
      throw new Error("Not used by this view");
    },
    query: vi.fn(() => Promise.resolve({ content: [] })),
    setViewState,
    close: vi.fn(() => Promise.resolve()),
  };
  return {
    runtime,
    scheduleModelContext,
    setViewState,
    listeners,
    hostListeners,
    emit: (next: ViewerSessionState<WebAppModel>) => {
      state = next;
      for (const listener of listeners) listener(next);
    },
  };
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.replaceChildren();
});

describe("Web App view", { tags: ["mock"] }, () => {
  it("isolates HTML, validates navigation, reloads, and falls back when a page disappears", () => {
    const root = document.createElement("main");
    document.body.append(root);
    const onRender = vi.fn();
    const mounted = mountWebApp(root, SAMPLE_MODEL, { onRender });
    const frame = root.querySelector("iframe")!;
    const navigate = (
      path: string,
      source: Window | null = frame.contentWindow,
    ) => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "ipab-web-app:navigate", path },
          source,
        }),
      );
    };
    try {
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
      expect(frame.referrerPolicy).toBe("no-referrer");
      expect(root.querySelector("strong")?.textContent).toBe(
        SAMPLE_MODEL.descriptor.title,
      );
      expect(root.querySelector("script")).toBeNull();
      expect(frame.srcdoc).toContain("<h1>Home</h1>");
      navigate("web/pages/about.html", window);
      navigate("web/missing.html");
      navigate("web/index.js");
      window.dispatchEvent(
        new MessageEvent("message", {
          data: null,
          source: frame.contentWindow,
        }),
      );
      expect(root.querySelector(".web-app-header span")?.textContent).toBe(
        "web/index.html",
      );
      navigate("web/pages/about.html");
      expect(frame.srcdoc).toContain("<h1>About</h1>");
      expect(root.querySelector(".web-app-header span")?.textContent).toBe(
        "web/pages/about.html",
      );
      frame.srcdoc = "";
      root.querySelector("button")!.click();
      expect(frame.srcdoc).toContain("<h1>About</h1>");
      mounted.update({ ...SAMPLE_MODEL, assets: [SAMPLE_MODEL.assets[0]!] });
      expect(frame.srcdoc).toContain("<h1>Home</h1>");
      expect(onRender).toHaveBeenCalledTimes(4);
    } finally {
      mounted.dispose();
    }
    expect(root.childElementCount).toBe(0);
  });

  it("bridges iframe element selections and Agent citations bidirectionally without resetting iframe state", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    const {
      runtime,
      emit,
      listeners,
      hostListeners,
      scheduleModelContext,
      setViewState,
    } = createRuntime();
    const unmount = mountWebAppView(root, runtime);
    expect(unmount).toBeTypeOf("function");
    const selection = selectionState.current!;
    const dispose = vi.spyOn(selection, "dispose");
    const frame = root.querySelector("iframe")!;
    const shell = root.querySelector<HTMLElement>(".web-app-shell")!;
    const shadow = document.querySelector(
      "[data-ipab-selection-host]",
    )!.shadowRoot!;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");
    try {
      const [selectionRuntime, options] =
        vi.mocked(mountViewerSelection).mock.calls[0]!;
      expect(selectionRuntime).toBe(runtime);
      expect(options.strategy).toMatchObject({ type: "custom" });
      expect(options.position).toBe("bottom-right");
      expect(options.zIndex).toEqual({ overlay: 20, dock: 30 });
      expect(shell.dataset.theme).toBe("dark");
      for (const listener of hostListeners) listener({ theme: "" });
      expect(shell.dataset.theme).toBe("light");
      expect(root.querySelector('[role="status"]')?.textContent).toBe(
        `Revision 0 · Read-only · ${CID}`,
      );

      // Opening the picker activates select-mode inside the isolated iframe.
      shadow
        .querySelector<HTMLButtonElement>('[data-action="toggle-panel"]')!
        .click();
      expect(shell.dataset.picking).toBe("true");
      expect(postMessage).toHaveBeenCalledWith(
        { type: "ipab-web-app:set-select-mode", enabled: true },
        "*",
      );

      // Human picks arbitrary elements inside the iframe.
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: {
            type: "ipab-web-app:selections",
            selections: [
              {
                id: "sel-1",
                locator: "web/index.html#h1",
                kind: "element",
                pagePath: "web/index.html",
                selector: "h1",
                tag: "h1",
                text: "Field counter",
                htmlExcerpt: "<h1>Field counter</h1>",
                rect: { x: 12, y: 20, width: 200, height: 32 },
              },
              {
                id: "sel-2",
                locator: "web/index.html#button#increment",
                kind: "element",
                pagePath: "web/index.html",
                selector: "button#increment",
                tag: "button",
                text: "Add one",
                htmlExcerpt: '<button id="increment">Add one</button>',
                rect: { x: 12, y: 80, width: 110, height: 36 },
              },
              {
                // Empty selector is ignored
                selector: "   ",
              },
              {
                // Text selection without explicit locator/pagePath/rect and long text > 36 chars
                kind: "text",
                selector: "p.summary",
                text: "A very long paragraph selection that clearly exceeds thirty-six characters in total",
              },
              {
                // Element selection without text or tag, falling back to selector and htmlExcerpt
                selector: "div.empty",
                htmlExcerpt: '<div class="empty"></div>',
              },
            ],
          },
        }),
      );
      expect(selection.getSnapshot().items.map(({ ref }) => ref)).toEqual([
        1, 2, 3, 4,
      ]);
      expect(JSON.stringify(scheduleModelContext.mock.calls)).toContain("[1]");
      expect(JSON.stringify(scheduleModelContext.mock.calls)).toContain(
        "web/index.html#h1",
      );
      expect(JSON.stringify(scheduleModelContext.mock.calls)).toContain(
        "web/index.html#button#increment",
      );

      // Escape inside the iframe syncs picking state back to the host.
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: { type: "ipab-web-app:select-mode", enabled: false },
        }),
      );
      expect(shell.dataset.picking).toBe("false");

      // Citation-only and metadata updates must not reset author-page JS state.
      frame.srcdoc = "<p>Live page state</p>";
      emit({
        ...runtime.current,
        meta: { ...runtime.current.meta, revision: 2 },
      });
      expect(frame.srcdoc).toBe("<p>Live page state</p>");
      expect(root.querySelector('[role="status"]')?.textContent).toContain(
        "Revision 2 · Read-only",
      );

      postMessage.mockClear();
      emit({
        ...runtime.current,
        meta: {
          ...runtime.current.meta,
          citations: {
            seq: 1,
            citations: [
              {
                locator: "web/index.html#button#increment",
                ref: 2,
                label: "Add one button",
              },
              {
                locator: "h1@text:1",
                ref: 3,
                label: "Inline heading",
              },
            ],
            panelOpen: true,
            picking: true,
            focus: 2,
          },
        },
      });
      expect(selection.getSnapshot()).toMatchObject({
        expanded: true,
        picking: true,
        items: [
          { ref: 2, locator: "web/index.html#button#increment" },
          { ref: 3, locator: "h1@text:1" },
        ],
      });
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: "ipab-web-app:sync-citations",
          citations: [
            {
              ref: 2,
              locator: "web/index.html#button#increment",
              selector: "button#increment",
              label: "Add one button",
            },
            {
              ref: 3,
              locator: "h1@text:1",
              selector: "h1",
              label: "Inline heading",
            },
          ],
        },
        "*",
      );
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: "ipab-web-app:focus-citation",
          locator: "web/index.html#button#increment",
          selector: "button#increment",
          scroll: true,
        },
        "*",
      );
      expect(frame.srcdoc).toBe("<p>Live page state</p>");

      // Focusing a citation on another page navigates, syncs viewState, and replays focus (including scroll: false) on load.
      postMessage.mockClear();
      setViewState.mockClear();
      emit({
        ...runtime.current,
        meta: {
          ...runtime.current.meta,
          citations: {
            seq: 2,
            citations: [{ locator: "web/pages/about.html#h1", ref: 1 }],
            focus: "web/pages/about.html#h1",
            scroll: false,
          },
        },
      });
      expect(frame.srcdoc).toContain("<h1>About</h1>");
      expect(setViewState).toHaveBeenCalledWith({
        currentPage: "web/pages/about.html",
      });
      frame.dispatchEvent(new Event("load"));
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: "ipab-web-app:focus-citation",
          locator: "web/pages/about.html#h1",
          selector: "h1",
          scroll: false,
        },
        "*",
      );

      // Agent set_view_state navigates back to index.html without calling setViewState again.
      setViewState.mockClear();
      emit({
        ...runtime.current,
        meta: {
          ...runtime.current.meta,
          viewStateSeq: 2,
          viewState: { currentPage: "web/index.html" },
        },
      });
      expect(frame.srcdoc).toContain("<h1>Home</h1>");
      expect(setViewState).not.toHaveBeenCalled();

      // User navigating inside the iframe syncs currentPage to viewState.
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: {
            type: "ipab-web-app:navigate",
            path: "web/pages/about.html",
          },
        }),
      );
      expect(setViewState).toHaveBeenCalledWith({
        currentPage: "web/pages/about.html",
      });

      emit({
        model: { ...SAMPLE_MODEL, bundleCid: "next-bundle" },
        meta: {
          ...runtime.current.meta,
          bundleCid: "next-bundle",
          bundle: { cid: "next-bundle", typeCid: CID },
        },
      });
      expect(root.querySelector('[role="status"]')?.textContent).toContain(
        "Read-only · next-bundle",
      );
      expect(frame.srcdoc).toContain("<h1>Home</h1>");
      await Promise.resolve();
    } finally {
      if (typeof unmount === "function") unmount();
    }
    expect(dispose).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);
    expect(hostListeners.size).toBe(0);
    expect(document.querySelector("[data-ipab-selection-host]")).toBeNull();
    expect(root.childElementCount).toBe(0);
  });

  it("defers srcdoc until delayed chunk hydration completes and renders once", async () => {
    const jsSource = `window.__runs=(window.__runs||0)+1;${"//x".repeat(4000)}`;
    const jsonSource = JSON.stringify({ items: "v".repeat(12000) });
    const jsBytes = new TextEncoder().encode(jsSource);
    const jsonBytes = new TextEncoder().encode(jsonSource);
    const jsPart0 = jsBytes.subarray(0, Math.ceil(jsBytes.byteLength / 2));
    const jsPart1 = jsBytes.subarray(Math.ceil(jsBytes.byteLength / 2));

    const chunkedModel: WebAppModel = {
      bundleCid: CID,
      descriptor: {
        version: 1,
        title: "Chunked App",
        entry: "web/index.html",
      },
      assets: [
        {
          path: "web/index.html",
          mimeType: "text/html; charset=utf-8",
          encoding: "utf8",
          content:
            '<!doctype html><html><body><script src="app.js"></script><script>fetch("data.json")</script></body></html>',
          sizeBytes: 109,
        },
        {
          path: "web/app.js",
          mimeType: "text/javascript; charset=utf-8",
          encoding: "utf8",
          content: "",
          sizeBytes: jsBytes.byteLength,
          chunked: true,
          chunkCount: 2,
          contentSha256: sha256Hex(jsBytes),
        },
        {
          path: "web/data.json",
          mimeType: "application/json; charset=utf-8",
          encoding: "utf8",
          content: "",
          sizeBytes: jsonBytes.byteLength,
          chunked: true,
          chunkCount: 1,
          contentSha256: sha256Hex(jsonBytes),
        },
      ],
      totalBytes: 109 + jsBytes.byteLength + jsonBytes.byteLength,
    };

    const pending: Array<{
      readonly path: string;
      readonly part: number;
      resolve: (value: {
        content: [];
        structuredContent: Record<string, unknown>;
      }) => void;
    }> = [];
    const query = vi.fn((name: string, input?: unknown) => {
      expect(name).toBe("read_asset_chunk");
      const { path, part } = input as { path: string; part: number };
      return new Promise<{
        content: [];
        structuredContent: Record<string, unknown>;
      }>((resolve) => {
        pending.push({ path, part, resolve });
      });
    });

    const runtime: ViewerRuntime<WebAppModel> = {
      current: {
        model: chunkedModel,
        meta: {
          revision: 1,
          bundleCid: CID,
          bundle: { cid: CID, typeCid: CID },
          readOnly: true,
          status: "open",
          citations: null,
          viewState: { currentPage: "web/index.html" },
          viewStateSeq: 0,
        },
      },
      hostContext: {},
      scheduleModelContext: vi.fn(() => Promise.resolve()),
      subscribe: () => () => {},
      subscribeHostContext: () => () => {},
      sendMessage: vi.fn(() => Promise.resolve()),
      createEmbeddedSessionHostBridge() {
        throw new Error("Not used by this view");
      },
      query,
      setViewState: vi.fn(() => Promise.resolve(runtime.current)),
      close: vi.fn(() => Promise.resolve()),
    };

    const root = document.createElement("main");
    const unmount = mountWebAppView(root, runtime);
    try {
      const frame = root.querySelector<HTMLIFrameElement>("iframe")!;
      const reload = root.querySelector<HTMLButtonElement>("header button")!;
      const status = root.querySelector<HTMLElement>('[role="status"]')!;

      // Before chunks resolve: loading state only, srcdoc never written, reload disabled.
      expect(frame.hasAttribute("srcdoc")).toBe(false);
      expect(frame.srcdoc).toBe("");
      expect(reload.disabled).toBe(true);
      expect(status.textContent).toContain("Loading Web App assets");

      // Spy on srcdoc setter to verify it is written exactly once after hydration.
      const srcdocWrites: string[] = [];
      const protoDesc = Object.getOwnPropertyDescriptor(
        HTMLIFrameElement.prototype,
        "srcdoc",
      )!;
      Object.defineProperty(frame, "srcdoc", {
        configurable: true,
        get: () => protoDesc.get!.call(frame) as string,
        set: (value: string) => {
          srcdocWrites.push(value);
          protoDesc.set!.call(frame, value);
        },
      });

      reload.click();
      expect(srcdocWrites).toHaveLength(0);
      expect(frame.hasAttribute("srcdoc")).toBe(false);

      // Resolve chunks step-by-step across microtasks.
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ path: "web/app.js", part: 0 });
      pending.shift()!.resolve({
        content: [],
        structuredContent: {
          bundleCid: CID,
          path: "web/app.js",
          part: 0,
          count: 2,
          totalBytes: jsBytes.byteLength,
          sha256: sha256Hex(jsBytes),
          dataBase64: encodeBytesToBase64(jsPart0),
        },
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(srcdocWrites).toHaveLength(0);

      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ path: "web/app.js", part: 1 });
      pending.shift()!.resolve({
        content: [],
        structuredContent: {
          bundleCid: CID,
          path: "web/app.js",
          part: 1,
          count: 2,
          totalBytes: jsBytes.byteLength,
          sha256: sha256Hex(jsBytes),
          dataBase64: encodeBytesToBase64(jsPart1),
        },
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(srcdocWrites).toHaveLength(0);

      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ path: "web/data.json", part: 0 });
      pending.shift()!.resolve({
        content: [],
        structuredContent: {
          bundleCid: CID,
          path: "web/data.json",
          part: 0,
          count: 1,
          totalBytes: jsonBytes.byteLength,
          sha256: sha256Hex(jsonBytes),
          dataBase64: encodeBytesToBase64(jsonBytes),
        },
      });
      await new Promise((r) => setTimeout(r, 0));

      expect(srcdocWrites).toHaveLength(1);
      expect(srcdocWrites[0]).toContain("window.__runs=(window.__runs||0)+1;");
      expect(srcdocWrites[0]).toContain("data.json");
      expect(reload.disabled).toBe(false);
      expect(status.textContent).toContain(`Revision 1 · Read-only · ${CID}`);
    } finally {
      if (typeof unmount === "function") unmount();
    }
  });

  it("never writes srcdoc when chunk hydration fails or fails digest verification", async () => {
    const jsBytes = new TextEncoder().encode("window.__shouldNotRun = true;");
    const chunkedModel: WebAppModel = {
      bundleCid: CID,
      descriptor: {
        version: 1,
        title: "Broken Chunked App",
        entry: "web/index.html",
      },
      assets: [
        {
          path: "web/index.html",
          mimeType: "text/html; charset=utf-8",
          encoding: "utf8",
          content:
            '<!doctype html><html><body><script src="app.js"></script></body></html>',
          sizeBytes: 71,
        },
        {
          path: "web/app.js",
          mimeType: "text/javascript; charset=utf-8",
          encoding: "utf8",
          content: "",
          sizeBytes: jsBytes.byteLength,
          chunked: true,
          chunkCount: 1,
          contentSha256: sha256Hex(jsBytes),
        },
      ],
      totalBytes: 71 + jsBytes.byteLength,
    };

    const makeRuntime = (
      query: ViewerRuntime<WebAppModel>["query"],
    ): ViewerRuntime<WebAppModel> => ({
      current: {
        model: chunkedModel,
        meta: {
          revision: 1,
          bundleCid: CID,
          bundle: { cid: CID, typeCid: CID },
          readOnly: true,
          status: "open",
          citations: null,
          viewState: { currentPage: "web/index.html" },
          viewStateSeq: 0,
        },
      },
      hostContext: {},
      scheduleModelContext: vi.fn(() => Promise.resolve()),
      subscribe: () => () => {},
      subscribeHostContext: () => () => {},
      sendMessage: vi.fn(() => Promise.resolve()),
      createEmbeddedSessionHostBridge() {
        throw new Error("Not used by this view");
      },
      query,
      setViewState: vi.fn(() => Promise.resolve(makeRuntime(query).current)),
      close: vi.fn(() => Promise.resolve()),
    });

    // Case 1: chunk fetch error
    const root1 = document.createElement("main");
    const unmount1 = mountWebAppView(
      root1,
      makeRuntime(
        vi.fn(() => Promise.reject(new Error("chunk transport timeout"))),
      ),
    );
    try {
      await new Promise((r) => setTimeout(r, 0));
      const frame = root1.querySelector<HTMLIFrameElement>("iframe")!;
      const reload = root1.querySelector<HTMLButtonElement>("header button")!;
      const status = root1.querySelector<HTMLElement>('[role="status"]')!;
      expect(frame.hasAttribute("srcdoc")).toBe(false);
      expect(frame.srcdoc).toBe("");
      expect(reload.disabled).toBe(true);
      expect(status.textContent).toContain("Failed to load Web App assets");
      expect(status.textContent).toContain("chunk transport timeout");
      reload.click();
      expect(frame.hasAttribute("srcdoc")).toBe(false);
    } finally {
      if (typeof unmount1 === "function") unmount1();
    }

    // Case 2: SHA-256 digest mismatch
    const tampered = new TextEncoder().encode("window.__shouldNotRun = 1234;");
    const root2 = document.createElement("main");
    const unmount2 = mountWebAppView(
      root2,
      makeRuntime(
        vi.fn(() =>
          Promise.resolve({
            content: [],
            structuredContent: {
              bundleCid: CID,
              path: "web/app.js",
              part: 0,
              count: 1,
              totalBytes: jsBytes.byteLength,
              sha256: sha256Hex(jsBytes),
              dataBase64: encodeBytesToBase64(tampered),
            },
          }),
        ),
      ),
    );
    try {
      await new Promise((r) => setTimeout(r, 0));
      const frame = root2.querySelector<HTMLIFrameElement>("iframe")!;
      const reload = root2.querySelector<HTMLButtonElement>("header button")!;
      const status = root2.querySelector<HTMLElement>('[role="status"]')!;
      expect(frame.hasAttribute("srcdoc")).toBe(false);
      expect(frame.srcdoc).toBe("");
      expect(reload.disabled).toBe(true);
      expect(status.textContent).toContain("Failed to load Web App assets");
      expect(status.textContent).toContain("SHA-256 mismatch");
    } finally {
      if (typeof unmount2 === "function") unmount2();
    }

    // Case 3: MCP tool error result (isError: true)
    const root3 = document.createElement("main");
    const unmount3 = mountWebAppView(
      root3,
      makeRuntime(
        vi.fn(() =>
          Promise.resolve({
            isError: true,
            content: [
              { type: "text" as const, text: "chunk store unavailable" },
            ],
          }),
        ),
      ),
    );
    try {
      await new Promise((r) => setTimeout(r, 0));
      const frame = root3.querySelector<HTMLIFrameElement>("iframe")!;
      const reload = root3.querySelector<HTMLButtonElement>("header button")!;
      const status = root3.querySelector<HTMLElement>('[role="status"]')!;
      expect(frame.hasAttribute("srcdoc")).toBe(false);
      expect(frame.srcdoc).toBe("");
      expect(reload.disabled).toBe(true);
      expect(status.textContent).toContain("Failed to load Web App assets");
      expect(status.textContent).toContain("chunk store unavailable");
    } finally {
      if (typeof unmount3 === "function") unmount3();
    }
  });

  it("boots the SDK viewer with appInfo, container, mount and host options", async () => {
    const root = document.createElement("main");
    const dispose = vi.fn();
    vi.mocked(bootViewer).mockResolvedValue({ dispose });
    const booted = await bootWebApp(root, { window, document });
    expect(bootViewer).toHaveBeenCalledWith({
      appInfo: { name: "ipab-webapp-viewer", version: "0.0.0" },
      container: root,
      mount: mountWebAppView,
      window,
      document,
    });
    booted.dispose();
    expect(dispose).toHaveBeenCalledOnce();
    const boot: typeof bootViewer = vi.fn(() => Promise.resolve({ dispose }));
    await bootWebApp(root, { boot });
    expect(boot).toHaveBeenCalledOnce();
  });
});
