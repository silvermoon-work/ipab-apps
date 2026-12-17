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
      confirmedCid: CID,
      dirty: false,
      readOnly: true,
      status: "open",
      bundle: { cid: CID, typeCid: CID },
      target: null,
      pendingDraft: null,
    },
  };
  const listeners = new Set<(next: ViewerSessionState<WebAppModel>) => void>();
  const hostListeners = new Set<(context: McpAppHostContext) => void>();
  const scheduleModelContext = vi.fn(() => Promise.resolve());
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
    close: vi.fn(() => Promise.resolve()),
  };
  return {
    runtime,
    scheduleModelContext,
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
    const stage = root.querySelector<HTMLElement>(".web-app-stage")!;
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
      expect(stage.dataset.ipabTarget).toBe("web-app:stage:web/index.html");
      navigate("web/pages/about.html");
      expect(frame.srcdoc).toContain("<h1>About</h1>");
      expect(stage.dataset.ipabTarget).toBe(
        "web-app:stage:web/pages/about.html",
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

  it("syncs human citations and Agent directives, preserves iframe state, and disposes selection", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    const { runtime, emit, listeners, hostListeners, scheduleModelContext } =
      createRuntime();
    const unmount = mountWebAppView(root, runtime);
    expect(unmount).toBeTypeOf("function");
    const selection = selectionState.current!;
    const syncDom = vi.spyOn(selection, "syncDom");
    const dispose = vi.spyOn(selection, "dispose");
    const stage = root.querySelector<HTMLElement>(".web-app-stage")!;
    const title = root.querySelector<HTMLElement>("strong")!;
    const frame = root.querySelector("iframe")!;
    const shell = root.querySelector<HTMLElement>(".web-app-shell")!;
    const shadow = document.querySelector(
      "[data-ipab-selection-host]",
    )!.shadowRoot!;
    const rect = new DOMRect(0, 60, 800, 500);
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(rect);
    vi.spyOn(title, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 100, 40),
    );
    const scroll = vi.fn();
    stage.scrollIntoView = scroll;
    try {
      const [selectionRuntime, options] =
        vi.mocked(mountViewerSelection).mock.calls[0]!;
      expect(selectionRuntime).toBe(runtime);
      expect(options.strategy).toMatchObject({ type: "dom", root });
      expect(options.position).toBe("bottom-right");
      expect(options.zIndex).toEqual({ overlay: 20, dock: 30 });
      for (const node of root.querySelectorAll<HTMLElement>(
        "[data-ipab-target]",
      )) {
        expect(node.dataset.ipabLabel).toBeTruthy();
        expect(node.dataset.ipabKind).toBeTruthy();
        expect(node.dataset.ipabExcerpt).toBeTruthy();
      }
      expect(shell.dataset.theme).toBe("dark");
      for (const listener of hostListeners) listener({ theme: "" });
      expect(shell.dataset.theme).toBe("light");
      expect(root.querySelector('[role="status"]')?.textContent).toBe(
        `Revision 0 · Clean · Confirmed ${CID}`,
      );

      shadow
        .querySelector<HTMLButtonElement>('[data-action="toggle-panel"]')!
        .click();
      expect(shell.dataset.picking).toBe("true");
      title.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      stage.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      expect(selection.getSnapshot().items.map(({ ref }) => ref)).toEqual([
        1, 2,
      ]);
      expect(JSON.stringify(scheduleModelContext.mock.calls)).toContain("[1]");
      expect(JSON.stringify(scheduleModelContext.mock.calls)).toContain("[2]");
      expect(JSON.stringify(scheduleModelContext.mock.calls)).toContain(
        "web-app:stage:web/index.html",
      );

      // Citation-only and metadata updates must not reset author-page JS state.
      frame.srcdoc = "<p>Live page state</p>";
      emit({
        ...runtime.current,
        meta: { ...runtime.current.meta, revision: 2, dirty: true },
      });
      expect(frame.srcdoc).toBe("<p>Live page state</p>");
      expect(root.querySelector('[role="status"]')?.textContent).toContain(
        "Revision 2 · Dirty",
      );
      shadow
        .querySelector<HTMLButtonElement>('[data-action="toggle-panel"]')!
        .click();
      expect(shell.dataset.picking).toBe("false");
      expect(shadow.querySelector<HTMLElement>(".panel")!.hidden).toBe(true);
      const region = {
        x: 0.1,
        y: 0.2,
        width: 0.3,
        height: 0.4,
        unit: "ratio" as const,
      };
      emit({
        ...runtime.current,
        meta: {
          ...runtime.current.meta,
          citations: {
            seq: 1,
            citations: [{ locator: stage.dataset.ipabTarget!, ref: 2, region }],
            panelOpen: true,
            picking: true,
            focus: 2,
          },
        },
      });
      expect(selection.getSnapshot()).toMatchObject({
        expanded: true,
        picking: true,
        items: [{ ref: 2, locator: stage.dataset.ipabTarget, region }],
      });
      expect(shadow.querySelector<HTMLElement>(".panel")!.hidden).toBe(false);
      expect(shell.dataset.picking).toBe("true");
      expect(shadow.querySelector('[data-focused="true"]')).not.toBeNull();
      expect(scroll).toHaveBeenCalled();
      const box = shadow.querySelector<HTMLElement>(".box-selected")!;
      expect([
        box.style.left,
        box.style.top,
        box.style.width,
        box.style.height,
      ]).toEqual(["80px", "160px", "240px", "200px"]);
      expect(frame.srcdoc).toBe("<p>Live page state</p>");
      expect(syncDom).toHaveBeenCalled();

      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "ipab-web-app:navigate", path: "web/pages/about.html" },
          source: frame.contentWindow,
        }),
      );
      expect(selection.getSnapshot().items).toEqual([]);
      expect(syncDom).toHaveBeenCalled();
      emit({
        model: { ...SAMPLE_MODEL, bundleCid: "next-bundle" },
        meta: {
          ...runtime.current.meta,
          confirmedCid: "next-bundle",
          dirty: false,
          bundle: { cid: "next-bundle", typeCid: CID },
        },
      });
      expect(stage.dataset.ipabTarget).toBe("web-app:stage:web/index.html");
      expect(root.querySelector('[role="status"]')?.textContent).toContain(
        "Clean · Confirmed next-bundle",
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
      appInfo: { name: "ipab-web-app", version: "0.0.0" },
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
