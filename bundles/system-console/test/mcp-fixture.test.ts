import type { Exit, Snapshot } from "@ipab/kernel-client";
import { describe, expect, it, vi } from "vitest";
import {
  assertKilledSessionExit,
  assertNormalSessionExit,
  formatSessionExit,
  stopSessionGracefully,
  waitForSessionExit,
  type SessionLifecycleClient,
} from "../../../test/mcp-fixture.js";

function exitedSnapshot(
  sessionId: string,
  exit: Exit,
): Pick<Snapshot, "process"> {
  return {
    process: {
      sessionId,
      appCid: "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
      argv: [],
      startedAt: "2026-01-01T00:00:00.000Z",
      state: {
        kind: "exited",
        endedAt: "2026-01-01T00:00:01.000Z",
        exit,
      },
    },
  };
}

function runningSnapshot(sessionId: string): Pick<Snapshot, "process"> {
  return {
    process: {
      sessionId,
      appCid: "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
      argv: [],
      startedAt: "2026-01-01T00:00:00.000Z",
      state: {
        kind: "running",
      },
    },
  };
}

describe("mcp-fixture session exit verification", { tags: ["unit"] }, () => {
  it("formats and validates normal vs killed exits", () => {
    expect(formatSessionExit({ kind: "code", code: 0 })).toBe("code(0)");
    expect(formatSessionExit({ kind: "code", code: 2 })).toBe("code(2)");
    expect(formatSessionExit({ kind: "signal", signal: 15 })).toBe(
      "signal(15)",
    );
    expect(formatSessionExit({ kind: "killed" })).toBe("killed");
    expect(formatSessionExit({ kind: "unknown" })).toBe("unknown");

    expect(() => {
      assertNormalSessionExit("s1", { kind: "code", code: 0 });
    }).not.toThrow();
    expect(() => {
      assertNormalSessionExit("s1", { kind: "code", code: 1 });
    }).toThrow(/exited abnormally with code\(1\)/);
    expect(() => {
      assertNormalSessionExit("s1", { kind: "signal", signal: 15 });
    }).toThrow(/exited abnormally with signal\(15\)/);
    expect(() => {
      assertNormalSessionExit("s1", { kind: "killed" });
    }).toThrow(/exited abnormally with killed/);
    expect(() => {
      assertNormalSessionExit("s1", { kind: "unknown" });
    }).toThrow(/exited abnormally with unknown/);

    expect(() => {
      assertKilledSessionExit("s2", { kind: "killed" });
    }).not.toThrow();
    expect(() => {
      assertKilledSessionExit("s2", { kind: "signal", signal: 9 });
    }).not.toThrow();
    expect(() => {
      assertKilledSessionExit("s2", { kind: "code", code: 0 });
    }).toThrow(/expected killed or signal/);
    expect(() => {
      assertKilledSessionExit("s2", { kind: "code", code: 1 });
    }).toThrow(/expected killed or signal/);
    expect(() => {
      assertKilledSessionExit("s2", { kind: "unknown" });
    }).toThrow(/expected killed or signal/);
  });

  it("waitForSessionExit rejects non-zero code, signal, killed, unknown, and timeout for normal expectation", async () => {
    const abnormalExits: Exit[] = [
      { kind: "code", code: 1 },
      { kind: "signal", signal: 9 },
      { kind: "killed" },
      { kind: "unknown" },
    ];
    for (const exit of abnormalExits) {
      const inspect = vi
        .fn<SessionLifecycleClient["inspect"]>()
        .mockResolvedValue(exitedSnapshot("sess-abnormal", exit));
      await expect(
        waitForSessionExit({ inspect }, "sess-abnormal", {
          timeoutMs: 200,
          pollIntervalMs: 5,
        }),
      ).rejects.toThrow(/exited abnormally/);
    }

    const stillRunning = vi
      .fn<SessionLifecycleClient["inspect"]>()
      .mockResolvedValue(runningSnapshot("sess-hang"));
    await expect(
      waitForSessionExit({ inspect: stillRunning }, "sess-hang", {
        timeoutMs: 30,
        pollIntervalMs: 5,
      }),
    ).rejects.toThrow(/did not exit within 30ms/);
  });

  it("waitForSessionExit accepts killed/signal for killed expectation and any exit for any expectation", async () => {
    const killedInspect = vi
      .fn<SessionLifecycleClient["inspect"]>()
      .mockResolvedValue(exitedSnapshot("sess-kill", { kind: "killed" }));
    await expect(
      waitForSessionExit({ inspect: killedInspect }, "sess-kill", {
        expect: "killed",
        pollIntervalMs: 5,
      }),
    ).resolves.toEqual({ kind: "killed" });

    const nonZeroInspect = vi
      .fn<SessionLifecycleClient["inspect"]>()
      .mockResolvedValue(exitedSnapshot("sess-any", { kind: "code", code: 2 }));
    await expect(
      waitForSessionExit({ inspect: nonZeroInspect }, "sess-any", {
        expect: "any",
        pollIntervalMs: 5,
      }),
    ).resolves.toEqual({ kind: "code", code: 2 });
  });

  it("stopSessionGracefully rejects already-exited abnormal sessions and abnormal exits after stop", async () => {
    const stop = vi
      .fn<SessionLifecycleClient["stop"]>()
      .mockResolvedValue(undefined);

    // Already exited with code 0 -> succeeds without calling stop
    const normalAlready = vi
      .fn<SessionLifecycleClient["inspect"]>()
      .mockResolvedValue(exitedSnapshot("s-ok", { kind: "code", code: 0 }));
    await expect(
      stopSessionGracefully({ inspect: normalAlready, stop }, "s-ok", {
        pollIntervalMs: 5,
      }),
    ).resolves.toEqual({ kind: "code", code: 0 });
    expect(stop).not.toHaveBeenCalled();

    // Already exited abnormally (killed / non-zero / signal) -> throws
    for (const exit of [
      { kind: "code", code: 137 } as const,
      { kind: "signal", signal: 9 } as const,
      { kind: "killed" } as const,
    ]) {
      const abnormalAlready = vi
        .fn<SessionLifecycleClient["inspect"]>()
        .mockResolvedValue(exitedSnapshot("s-bad", exit));
      await expect(
        stopSessionGracefully({ inspect: abnormalAlready, stop }, "s-bad", {
          pollIntervalMs: 5,
        }),
      ).rejects.toThrow(/exited abnormally/);
    }
    expect(stop).not.toHaveBeenCalled();

    // Running -> stop called -> exits abnormally -> throws
    const inspectAfterStop = vi
      .fn<SessionLifecycleClient["inspect"]>()
      .mockResolvedValueOnce(runningSnapshot("s-crash"))
      .mockResolvedValueOnce(
        exitedSnapshot("s-crash", { kind: "code", code: 1 }),
      );
    await expect(
      stopSessionGracefully({ inspect: inspectAfterStop, stop }, "s-crash", {
        pollIntervalMs: 5,
      }),
    ).rejects.toThrow(/exited abnormally with code\(1\)/);
    expect(stop).toHaveBeenCalledWith({ sessionId: "s-crash" });

    // Running -> stop called -> exits with code 0 -> succeeds
    stop.mockClear();
    const inspectNormalStop = vi
      .fn<SessionLifecycleClient["inspect"]>()
      .mockResolvedValueOnce(runningSnapshot("s-clean"))
      .mockResolvedValueOnce(
        exitedSnapshot("s-clean", { kind: "code", code: 0 }),
      );
    await expect(
      stopSessionGracefully({ inspect: inspectNormalStop, stop }, "s-clean", {
        pollIntervalMs: 5,
      }),
    ).resolves.toEqual({ kind: "code", code: 0 });
    expect(stop).toHaveBeenCalledWith({ sessionId: "s-clean" });
  });
});
