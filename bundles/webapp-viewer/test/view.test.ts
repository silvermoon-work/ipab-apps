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
