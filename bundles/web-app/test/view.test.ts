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
  it("renders title safely, sandboxes srcdoc, reloads, and navigates on valid frame messages", () => {
    const root = document.createElement("main");
    const mounted = mountWebApp(root, SAMPLE_MODEL);

    expect(root.querySelector("h1")?.textContent).toBe(
      SAMPLE_MODEL.descriptor.title,
    );
    expect(root.querySelector("header span")?.textContent).toBe(
      "web/index.html",
    );
    const frame = root.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame.referrerPolicy).toBe("no-referrer");
    expect(frame.srcdoc).toContain("<h1>Home</h1>");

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
    expect(root.querySelector("header span")?.textContent).toBe(
      "web/index.html",
    );

    // Navigate when message comes from the iframe's contentWindow
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "ipab-web-app:navigate", path: "web/pages/about.html" },
        source: frame.contentWindow,
      }),
    );
    expect(root.querySelector("header span")?.textContent).toBe(
      "web/pages/about.html",
    );
    expect(frame.srcdoc).toContain("<h1>About</h1>");

    // Reload refreshes current page
    frame.srcdoc = "";
    root.querySelector("button")!.click();
    expect(frame.srcdoc).toContain("<h1>About</h1>");

    // Update falls back to entry if current page disappears
    mounted.update({
      ...SAMPLE_MODEL,
      assets: [SAMPLE_MODEL.assets[0]!],
    });
    expect(root.querySelector("header span")?.textContent).toBe(
      "web/index.html",
    );

    mounted.dispose();
    expect(root.childElementCount).toBe(0);
  });

  it("wires mountWebAppView and bootWebApp with host theme and state subscriptions", async () => {
    const root = document.createElement("main");
    let stateListener: ((next: { model: WebAppModel }) => void) | undefined;
    let hostListener: ((context: McpAppHostContext) => void) | undefined;

    const runtime = {
      current: { model: SAMPLE_MODEL, meta: { status: "open" } },
      hostContext: { theme: "dark" },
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
    expect(
      root.querySelector(".web-app-shell")?.getAttribute("data-theme"),
    ).toBe("dark");
    hostListener!({ theme: "" });
    expect(
      root.querySelector(".web-app-shell")?.getAttribute("data-theme"),
    ).toBe("light");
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
