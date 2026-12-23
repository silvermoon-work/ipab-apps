import { runKernelApp } from "@ipab/app-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@ipab/app-sdk", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    runKernelApp: vi.fn(),
  };
});

const originalExitCode = process.exitCode;
afterEach(() => {
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
  vi.mocked(runKernelApp).mockReset();
});

describe("Web App entry", { tags: ["mock"] }, () => {
  it("starts runKernelApp and reports startup failures", async () => {
    vi.resetModules();
    vi.mocked(runKernelApp).mockResolvedValue(undefined);
    await import("../src/server/main.js");
    expect(runKernelApp).toHaveBeenCalledTimes(1);

    vi.resetModules();
    const error = new Error("Cannot open Bundle");
    vi.mocked(runKernelApp).mockRejectedValue(error);
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    await import("../src/server/main.js");
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(1);
    });
    expect(diagnostic).toHaveBeenCalledWith(error);
  });
});
