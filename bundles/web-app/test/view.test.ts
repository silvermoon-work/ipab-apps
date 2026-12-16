// @vitest-environment jsdom
import type {
  McpAppHostContext,
  ViewerViewRuntime,
} from "@ipab/open-sdk/viewer/view";
import { describe, expect, it, vi } from "vitest";
import type { WebAppModel } from "../src/shared/model.js";
import { bootWebApp, mountWebApp, mountWebAppView } from "../src/web/view.js";

const SAMPLE_MODEL: WebAppModel = {
  bundleCid: "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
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

describe("Web App view", { tags: ["mock"] }, () => {
  it("renders full-bleed srcdoc, navigates, drags floating dock, and reloads", () => {
    const root = document.createElement("main");
    const mounted = mountWebApp(root, SAMPLE_MODEL);

    const dock = root.querySelector<HTMLElement>(".floating-dock")!;
    const anchorBtn = root.querySelector<HTMLButtonElement>(".dock-anchor")!;
    expect(dock.getAttribute("data-page")).toBe("web/index.html");
    expect(dock.getAttribute("data-mode")).toBe("normal");
    const frame = root.querySelector("iframe")!;
    expect(frame.title).toBe(SAMPLE_MODEL.descriptor.title);
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame.referrerPolicy).toBe("no-referrer");
    expect(frame.srcdoc).toContain("<h1>Home</h1>");

    // Ignore non-left pointerdown, pointermove while idle, and tiny jitter (< 4px)
    anchorBtn.dispatchEvent(
      new MouseEvent("pointerdown", { button: 2, clientX: 700, clientY: 500 }),
    );
    window.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 10, clientY: 10 }),
    );
    expect(dock.classList.contains("is-dragging")).toBe(false);

    anchorBtn.setPointerCapture = vi.fn();
    anchorBtn.releasePointerCapture = vi.fn();
    anchorBtn.dispatchEvent(
      new MouseEvent("pointerdown", { button: 0, clientX: 700, clientY: 500 }),
    );
    window.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 701, clientY: 501 }),
    );
    expect(dock.classList.contains("is-dragging")).toBe(false);
    // Drag floating dock across viewport and verify side flip + click suppression
    window.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 100, clientY: 80 }),
    );
    expect(dock.classList.contains("is-dragging")).toBe(true);
    expect(dock.getAttribute("data-side")).toBe("left");
    expect(dock.getAttribute("data-vside")).toBe("top");
    window.dispatchEvent(new MouseEvent("pointerup"));
    window.dispatchEvent(new MouseEvent("pointerup"));
    expect(dock.classList.contains("is-dragging")).toBe(false);
    // Click right after drag does not toggle inspect mode
    anchorBtn.click();
    expect(dock.getAttribute("data-mode")).toBe("normal");
    // Fresh click toggles inspect mode on anchor
    anchorBtn.click();
    expect(dock.getAttribute("data-mode")).toBe("inspect");
    window.dispatchEvent(new Event("resize"));

    // Ignore messages from other sources or invalid payloads
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "ipab-web-app:navigate", path: "web/pages/about.html" },
        source: window,
      }),
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "other" },
        source: frame.contentWindow,
      }),
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "ipab-web-app:navigate", path: "web/missing.html" },
        source: frame.contentWindow,
      }),
    );
    expect(dock.getAttribute("data-page")).toBe("web/index.html");

    // Navigate when message comes from the iframe's contentWindow
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "ipab-web-app:navigate", path: "web/pages/about.html" },
        source: frame.contentWindow,
      }),
    );
    expect(dock.getAttribute("data-page")).toBe("web/pages/about.html");
    expect(frame.srcdoc).toContain("<h1>About</h1>");

    // Reload refreshes current page
    frame.srcdoc = "";
    root.querySelector<HTMLButtonElement>(".reload-btn")!.click();
    expect(frame.srcdoc).toContain("<h1>About</h1>");

    // Update falls back to entry if current page disappears
    mounted.update({
      ...SAMPLE_MODEL,
      assets: [SAMPLE_MODEL.assets[0]!],
    });
    expect(dock.getAttribute("data-page")).toBe("web/index.html");

    mounted.dispose();
    expect(root.childElementCount).toBe(0);
  });

  it("handles Select mode, element/text selections, Clear, and syncs model context", async () => {
    const root = document.createElement("main");
    let stateListener: ((next: { model: WebAppModel }) => void) | undefined;
    let hostListener: ((context: McpAppHostContext) => void) | undefined;
    const scheduleModelContext = vi.fn(() => Promise.resolve());

    const runtime = {
      current: { model: SAMPLE_MODEL, meta: { status: "open" } },
      hostContext: { theme: "dark" },
      scheduleModelContext,
      subscribe: vi.fn((fn: (next: { model: WebAppModel }) => void) => {
        stateListener = fn;
        return () => {};
      }),
      subscribeHostContext: vi.fn(
        (fn: (context: McpAppHostContext) => void) => {
          hostListener = fn;
          return () => {};
        },
      ),
    } as unknown as ViewerViewRuntime<WebAppModel>;

    const unmount = mountWebAppView(root, runtime);
    const frame = root.querySelector("iframe")!;
    const dock = root.querySelector<HTMLElement>(".floating-dock")!;
    const selectBtn = root.querySelector<HTMLButtonElement>(".select-btn")!;
    const clearBtn = root.querySelector<HTMLButtonElement>(".clear-btn")!;
    const badge = root.querySelector<HTMLElement>(".dock-badge")!;
    const selectionPanel = root.querySelector<HTMLElement>(".dock-selections")!;

    expect(
      root.querySelector(".web-app-shell")?.getAttribute("data-theme"),
    ).toBe("dark");
    hostListener!({ theme: "" });
    expect(
      root.querySelector(".web-app-shell")?.getAttribute("data-theme"),
    ).toBe("light");

    // Toggle select mode on and receive select-mode=false from frame
    selectBtn.click();
    expect(dock.getAttribute("data-mode")).toBe("inspect");
    expect(selectBtn.getAttribute("aria-pressed")).toBe("true");
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "ipab-web-app:select-mode", enabled: false },
        source: frame.contentWindow,
      }),
    );
    expect(dock.getAttribute("data-mode")).toBe("normal");
    expect(selectBtn.getAttribute("aria-pressed")).toBe("false");

    // Invalid selection payload is ignored
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "ipab-web-app:selections", selections: [{ bad: true }] },
        source: frame.contentWindow,
      }),
    );
    expect(selectionPanel.hidden).toBe(true);

    // Multiple selections update badge, numbered chips, and sync model context
    const longText = "a".repeat(60);
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "ipab-web-app:selections",
          selections: [
            {
              id: "sel-1",
              kind: "element",
              pagePath: "web/index.html",
              selector: "button#increment",
              tag: "button",
              text: longText,
              htmlExcerpt: '<button id="increment">Add one</button>',
              rect: { x: 10, y: 20, width: 100, height: 32 },
            },
            {
              id: "sel-2",
              kind: "element",
              pagePath: "web/index.html",
              selector: "img",
              tag: "img",
              text: "",
              htmlExcerpt: "",
              rect: { x: 0, y: 0, width: 40, height: 40 },
            },
          ],
        },
        source: frame.contentWindow,
      }),
    );
    expect(selectionPanel.hidden).toBe(false);
    expect(selectionPanel.querySelectorAll(".selection-chip")).toHaveLength(2);
    expect(selectionPanel.textContent).toContain("#1 button#increment");
    expect(selectionPanel.textContent).toContain("...");
    expect(selectionPanel.textContent).toContain("#2 img");
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("2");
    expect(clearBtn.hidden).toBe(false);
    expect(scheduleModelContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: [
          expect.objectContaining({
            type: "text",
            text: expect.stringMatching(
              /^#1 button#increment "a{25}\.\.\." · #2 img\n/,
            ) as unknown,
          }),
        ],
        structuredContent: expect.objectContaining({
          bundleCid: SAMPLE_MODEL.bundleCid,
          selections: expect.arrayContaining([
            expect.objectContaining({
              index: 1,
              id: "sel-1",
              selector: "button#increment",
            }),
            expect.objectContaining({
              index: 2,
              id: "sel-2",
              selector: "img",
            }),
          ]) as unknown,
        }) as unknown,
      }),
    );

    // Leaving iframe notifies child frame to hide hover shading
    frame.dispatchEvent(new MouseEvent("mouseleave"));

    // Removing a single chip keeps remaining selection and updates context
    selectionPanel.querySelector<HTMLButtonElement>(".chip-remove")!.click();
    expect(selectionPanel.querySelectorAll(".selection-chip")).toHaveLength(1);
    expect(selectionPanel.textContent).toContain("#1 img");
    expect(badge.textContent).toBe("1");

    // Clear button resets all selections and sends null model context
    clearBtn.click();
    expect(selectionPanel.hidden).toBe(true);
    expect(badge.hidden).toBe(true);
    expect(clearBtn.hidden).toBe(true);
    expect(scheduleModelContext).toHaveBeenLastCalledWith(null);

    // Reload clears active selections
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "ipab-web-app:selections",
          selections: [
            {
              id: "sel-3",
              kind: "text",
              pagePath: "web/index.html",
              selector: "p",
              tag: "p",
              text: "Hello",
              htmlExcerpt: "<p>Hello</p>",
              rect: { x: 0, y: 0, width: 80, height: 20 },
            },
          ],
        },
        source: frame.contentWindow,
      }),
    );
    root.querySelector<HTMLButtonElement>(".reload-btn")!.click();
    expect(selectionPanel.hidden).toBe(true);
    expect(scheduleModelContext).toHaveBeenLastCalledWith(null);

    stateListener!({ model: SAMPLE_MODEL });
    if (typeof unmount === "function") unmount();
    expect(root.childElementCount).toBe(0);

    const dispose = vi.fn();
    const boot = vi.fn(() => Promise.resolve({ dispose }));
    const booted = await bootWebApp(root, {
      boot: boot as unknown as Parameters<typeof bootWebApp>[1] extends infer O
        ? O extends { boot?: infer B }
          ? NonNullable<B>
          : never
        : never,
      window,
      document,
    });
    expect(boot).toHaveBeenCalledOnce();
    booted.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
