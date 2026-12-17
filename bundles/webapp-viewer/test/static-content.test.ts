import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeStaticAssetsMounts,
  encodeStaticAssetUrl,
  IPAB_STATIC_CHANNEL_NAME,
  tryMountStaticAssets,
  type StaticChannelHostLike,
  type StaticChannelLike,
} from "../src/server/static-content.js";

const SAMPLE_CID =
  "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const MOUNT_ID = "a".repeat(32);
const SESSION_TOKEN = "b".repeat(48);
const BASE_URL = `http://127.0.0.1:41234/ui/s/${SESSION_TOKEN}/a/${MOUNT_ID}/`;

function createChannelMock(options: { readonly closed?: boolean } = {}) {
  let onMsg: ((msg: Readonly<Record<string, unknown>>) => void) | undefined;
  let onClosed: ((reason?: string) => void) | undefined;
  let isClosed = options.closed ?? false;
  const sent: Readonly<Record<string, unknown>>[] = [];

  const close = vi.fn(() => {
    isClosed = true;
    return Promise.resolve();
  });
  const send = vi.fn((msg: Readonly<Record<string, unknown>>) => {
    sent.push(msg);
    return Promise.resolve();
  });

  const channel: StaticChannelLike = {
    get closed() {
      return isClosed;
    },
    send,
    close,
    onMessage(listener) {
      onMsg = listener;
      return () => {
        onMsg = undefined;
      };
    },
    onClose(listener) {
      onClosed = listener;
      return () => {
        onClosed = undefined;
      };
    },
  };

  return {
    channel,
    sent,
    send,
    close,
    deliver: (msg: Readonly<Record<string, unknown>>) => onMsg?.(msg),
    disconnect: (reason?: string) => onClosed?.(reason),
  };
}

afterEach(async () => {
  await closeStaticAssetsMounts();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ipab.static assets progressive mount", { tags: ["mock"] }, () => {
  it("registers bundle via JSON-RPC 2.0 and cleans up channel on close", async () => {
    const mock = createChannelMock();
    const openChannel = vi.fn(() => Promise.resolve(mock.channel));
    const host: StaticChannelHostLike = {
      capabilities: new Set(["channels"]),
      openChannel,
    };

    const pending = tryMountStaticAssets(SAMPLE_CID, { context: host });
    await vi.waitFor(() => {
      expect(mock.sent).toHaveLength(1);
    });
    expect(openChannel).toHaveBeenCalledWith(IPAB_STATIC_CHANNEL_NAME, {
      metadata: { modes: ["assets"] },
    });
    expect(mock.sent[0]).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "static.register",
      params: {
        cid: SAMPLE_CID,
        mode: "assets",
        excludeControlFiles: true,
        excludeManifestEntry: true,
      },
    });

    // Unrelated RPC message is ignored
    mock.deliver({ jsonrpc: "2.0", id: 99, result: {} });
    mock.deliver({
      jsonrpc: "2.0",
      id: 1,
      result: { mountId: MOUNT_ID, mode: "assets", baseUrl: BASE_URL },
    });

    const mount = await pending;
    expect(mount).not.toBeNull();
    expect(mount?.mountId).toBe(MOUNT_ID);
    expect(mount?.baseUrl).toBe(BASE_URL);
    expect(encodeStaticAssetUrl(BASE_URL, "web/my video.mp4")).toBe(
      `${BASE_URL}web/my%20video.mp4`,
    );

    await closeStaticAssetsMounts();
    expect(mock.close).toHaveBeenCalledWith("Web App session closed.");
  });

  it("falls back to null when host lacks channel support or rejects ipab.static", async () => {
    expect(
      await tryMountStaticAssets(SAMPLE_CID, { context: null }),
    ).toBeNull();

    // Reads globalThis.ipab by default when context is omitted
    vi.stubGlobal("ipab", undefined);
    expect(await tryMountStaticAssets(SAMPLE_CID)).toBeNull();
    vi.stubGlobal("ipab", {
      openChannel: vi.fn(() => Promise.reject(new Error("unsupported"))),
    });
    expect(await tryMountStaticAssets(SAMPLE_CID)).toBeNull();

    const noChannels: StaticChannelHostLike = {
      capabilities: new Set(),
      openChannel: vi.fn(),
    };
    expect(
      await tryMountStaticAssets(SAMPLE_CID, { context: noChannels }),
    ).toBeNull();

    const unsupported: StaticChannelHostLike = {
      capabilities: new Set(["channels"]),
      openChannel: vi.fn(() =>
        Promise.reject(new Error('Channel "ipab.static" is not supported')),
      ),
    };
    expect(
      await tryMountStaticAssets(SAMPLE_CID, { context: unsupported }),
    ).toBeNull();
  });

  it("falls back to null on RPC error, invalid payload, early close, closed channel, or timeout", async () => {
    // 1. JSON-RPC error
    const rpcErr = createChannelMock();
    const p1 = tryMountStaticAssets(SAMPLE_CID, {
      context: { openChannel: () => Promise.resolve(rpcErr.channel) },
    });
    await vi.waitFor(() => {
      expect(rpcErr.sent).toHaveLength(1);
    });
    rpcErr.deliver({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32602, message: "Mount limit exceeded" },
    });
    expect(await p1).toBeNull();
    expect(rpcErr.close).toHaveBeenCalled();

    // 2. Malformed baseUrl
    const badRes = createChannelMock();
    const p2 = tryMountStaticAssets(SAMPLE_CID, {
      context: { openChannel: () => Promise.resolve(badRes.channel) },
    });
    await vi.waitFor(() => {
      expect(badRes.sent).toHaveLength(1);
    });
    badRes.deliver({
      jsonrpc: "2.0",
      id: 1,
      result: {
        mountId: MOUNT_ID,
        mode: "assets",
        baseUrl: "https://evil.com/",
      },
    });
    expect(await p2).toBeNull();

    // 3. Early close
    const earlyClose = createChannelMock();
    const p3 = tryMountStaticAssets(SAMPLE_CID, {
      context: { openChannel: () => Promise.resolve(earlyClose.channel) },
    });
    await vi.waitFor(() => {
      expect(earlyClose.sent).toHaveLength(1);
    });
    earlyClose.disconnect("host closing");
    expect(await p3).toBeNull();

    // 4. Already closed channel
    const preClosed = createChannelMock({ closed: true });
    expect(
      await tryMountStaticAssets(SAMPLE_CID, {
        context: { openChannel: () => Promise.resolve(preClosed.channel) },
      }),
    ).toBeNull();

    // 5. Timeout
    vi.useFakeTimers();
    const slow = createChannelMock();
    const p5 = tryMountStaticAssets(SAMPLE_CID, {
      context: { openChannel: () => Promise.resolve(slow.channel) },
      timeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(await p5).toBeNull();
  });

  it("propagates caller AbortSignal cancellation", async () => {
    const controller = new AbortController();
    controller.abort(new Error("user cancelled"));
    await expect(
      tryMountStaticAssets(SAMPLE_CID, {
        context: null,
        signal: controller.signal,
      }),
    ).rejects.toThrow("user cancelled");

    const openAbort = new AbortController();
    await expect(
      tryMountStaticAssets(SAMPLE_CID, {
        context: {
          openChannel: () => {
            openAbort.abort(new Error("aborted during open"));
            return Promise.reject(new Error("failed"));
          },
        },
        signal: openAbort.signal,
      }),
    ).rejects.toThrow("aborted during open");

    const midAbort = new AbortController();
    const mock = createChannelMock();
    const pending = tryMountStaticAssets(SAMPLE_CID, {
      context: { openChannel: () => Promise.resolve(mock.channel) },
      signal: midAbort.signal,
    });
    await vi.waitFor(() => {
      expect(mock.sent).toHaveLength(1);
    });
    midAbort.abort("non-error reason");
    await expect(pending).rejects.toThrow("Static assets mount aborted.");

    const raceAbort = new AbortController();
    const raceMock = createChannelMock();
    await expect(
      tryMountStaticAssets(SAMPLE_CID, {
        context: {
          openChannel: () => {
            raceAbort.abort(new Error("aborted right after open"));
            return Promise.resolve(raceMock.channel);
          },
        },
        signal: raceAbort.signal,
      }),
    ).rejects.toThrow("aborted right after open");
  });
});
