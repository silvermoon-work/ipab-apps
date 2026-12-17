import { runViewer } from "@ipab/viewer-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@ipab/viewer-sdk", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    runViewer: vi.fn(),
  };
});

const originalExitCode = process.exitCode;
afterEach(() => {
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
  vi.mocked(runViewer).mockReset();
});

describe("Web App entry", { tags: ["mock"] }, () => {
  it("starts runViewer with webAppViewer and reports startup failures", async () => {
    vi.resetModules();
    vi.mocked(runViewer).mockResolvedValue({
      status: "closed",
      bundleCid: "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
      revision: 0,
    });
    const fresh = await import("../src/server/app.js");
    await import("../src/server/main.js");
    expect(runViewer).toHaveBeenCalledWith({ viewer: fresh.webAppViewer });

    vi.resetModules();
    const error = new Error("Cannot open Bundle");
    vi.mocked(runViewer).mockRejectedValue(error);
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    await import("../src/server/main.js");
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(1);
    });
    expect(diagnostic).toHaveBeenCalledWith(error);
  });
});
