import { afterEach, describe, expect, it, vi } from "vitest";
import { runViewer } from "@ipab/viewer-sdk";
import type * as ViewerSdk from "@ipab/viewer-sdk";
import { noteViewer } from "../src/app.js";

vi.mock("@ipab/viewer-sdk", async (original) => ({
  ...(await original<typeof ViewerSdk>()),
  runViewer: vi.fn(),
}));
afterEach(() => {
  process.exitCode = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("declarative Open Note startup", { tags: ["mock"] }, () => {
  it("passes one minimal ViewerDefinition to runViewer", async () => {
    vi.mocked(runViewer).mockResolvedValue({
      status: "closed",
      bundleCid: "bafy-test",
      revision: 0,
    });
    await import("../src/main.js");
    expect(runViewer).toHaveBeenCalledWith({
      viewer: noteViewer,
    });
  });
  it.each([new Error("startup failed"), "not an Error"])(
    "reports startup failure only on stderr (%j)",
    async (failure) => {
      vi.mocked(runViewer).mockRejectedValue(failure);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await import("../src/main.js");
      await vi.waitFor(() => {
        expect(error).toHaveBeenCalled();
      });
      expect(process.exitCode).toBe(1);
    },
  );
});
