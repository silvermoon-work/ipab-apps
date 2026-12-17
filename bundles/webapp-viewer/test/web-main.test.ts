// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootWebApp } from "../src/web/view.js";

vi.mock("../src/web/view.js", () => ({ bootWebApp: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function prepareView() {
  const root = document.createElement("main");
  root.id = "web-app";
  document.body.replaceChildren(root);
  return { root };
}

describe("Web App view startup", { tags: ["mock"] }, () => {
  it("mounts the configured app and disposes it on pagehide", async () => {
    vi.resetModules();
    const { root } = prepareView();
    const dispose = vi.fn();
    vi.mocked(bootWebApp).mockResolvedValue({ dispose });
    await import("../src/web/main.js");
    expect(bootWebApp).toHaveBeenCalledWith(root);
    window.dispatchEvent(new Event("pagehide"));
    expect(dispose).toHaveBeenCalledOnce();
  });

  it.each([new Error("Host refused"), "failure"])(
    "displays and logs startup errors (%#)",
    async (error) => {
      vi.resetModules();
      const { root } = prepareView();
      const diagnostic = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      vi.mocked(bootWebApp).mockRejectedValue(error);
      await import("../src/web/main.js");
      expect(root.querySelector('[role="alert"]')?.textContent).toBe(
        error instanceof Error ? error.message : "Web App startup failed.",
      );
      expect(diagnostic).toHaveBeenCalledWith(error);
    },
  );

  it("reports a missing view container", async () => {
    vi.resetModules();
    prepareView();
    document.getElementById("web-app")!.remove();
    await expect(import("../src/web/main.js")).rejects.toThrow("incomplete");
  });
});
