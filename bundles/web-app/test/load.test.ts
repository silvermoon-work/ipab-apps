import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { loadWebApp } from "../src/server/load.js";
import {
  closeStaticAssetsMounts,
  type StaticChannelHostLike,
  type StaticChannelLike,
} from "../src/server/static-content.js";
import {
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_TOTAL_BYTES,
} from "../src/shared/model.js";
import { makeBundle, streamOf } from "./fixtures.js";

describe("Web App Bundle loading", { tags: ["unit"] }, () => {
  it("loads the real multi-page demo and binary assets while excluding control files", async () => {
    const root = fileURLToPath(new URL("../content", import.meta.url));
    const files: Record<string, Uint8Array> = {};
    for (const entry of await readdir(root, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isFile()) {
        const path = join(entry.parentPath, entry.name);
        const relative = path.slice(root.length + 1).replaceAll("\\", "/");
        files[relative] = await readFile(path);
      }
    }
    files["web/pixel.png"] = new Uint8Array([0, 255, 1]);
    files["web/raw.txt"] = new Uint8Array([0xff, 0xfe]);
    files["README"] = new TextEncoder().encode("no extension");
    files["private.yaml"] = new TextEncoder().encode("not a web resource");

    const result = await loadWebApp(await makeBundle(files));
    expect(result.descriptor).toEqual({
      version: 1,
      title: "Field counter",
      entry: "web/index.html",
    });
    const paths = result.assets.map((asset) => asset.path);
    expect(paths).toContain("web/index.html");
    expect(paths).toContain("web/pages/about.html");
    expect(paths).toContain("web/assets/math.js");
    expect(paths).not.toContain("app.yaml");
    expect(paths).not.toContain(".bundle.yaml");
    expect(paths).not.toContain(".bundle-type.json");
    expect(paths).not.toContain("private.yaml");
    expect(
      result.assets.find((a) => a.path === "web/pixel.png")?.encoding,
    ).toBe("base64");
    expect(result.assets.find((a) => a.path === "web/raw.txt")?.encoding).toBe(
      "base64",
    );
  });

  it("streams non-code media via ipab.static URLs without reading bytes when host supports it", async () => {
    const baseUrl = `http://127.0.0.1:45678/ui/s/${"b".repeat(48)}/a/${"a".repeat(32)}/`;
    const staticHost: StaticChannelHostLike = {
      capabilities: new Set(["channels"]),
      openChannel: vi.fn((): Promise<StaticChannelLike> => {
        let listener:
          ((msg: Readonly<Record<string, unknown>>) => void) | undefined;
        const channel: StaticChannelLike = {
          closed: false,
          onMessage(fn) {
            listener = fn;
            return () => {};
          },
          onClose: () => () => {},
          close: () => Promise.resolve(),
          send(msg) {
            queueMicrotask(() => {
              listener?.({
                jsonrpc: "2.0",
                id: msg.id,
                result: { mountId: "a".repeat(32), mode: "assets", baseUrl },
              });
            });
            return Promise.resolve();
          },
        };
        return Promise.resolve(channel);
      }),
    };

    const base = await makeBundle({
      "web/index.html":
        '<!doctype html><video src="./media/demo.mp4"></video><img src="./media/hero.png">',
      "web/media/demo.mp4": new Uint8Array([0, 1, 2]),
      "web/media/hero.png": new Uint8Array([0, 255]),
    });
    const readFileSpy = vi.fn((path: string) => base.readFile(path));

    try {
      const result = await loadWebApp(
        { ...base, readFile: readFileSpy },
        { staticHost },
      );
      expect(readFileSpy.mock.calls.map(([p]) => p)).toEqual([
        "app.yaml",
        "web/index.html",
      ]);

      const video = result.assets.find((a) => a.path === "web/media/demo.mp4");
      expect(video).toEqual({
        path: "web/media/demo.mp4",
        mimeType: "video/mp4",
        encoding: "url",
        content: `${baseUrl}web/media/demo.mp4`,
        sizeBytes: 0,
      });
    } finally {
      await closeStaticAssetsMounts();
    }
  });

  it.each([
    "version: 2\ntitle: Demo\nentry: web/index.html",
    "version: 1\ntitle: ' '\nentry: web/index.html",
    "version: 1\ntitle: Demo\nentry: web/index.html\nremote: true",
    "version: 1\ntitle: Demo\nentry: https://example.com/index.html",
    "version: 1\ntitle: Demo\nentry: ../index.html",
    "version: 1\ntitle: Demo\nentry: /index.html",
    "version: 1\ntitle: Demo\nentry: C:\\index.html",
    "version: 1\ntitle: Demo\nentry: web/%2e%2e/index.html",
    "version: 1\ntitle: Demo\nentry: web/main.js",
    "version: 1\ntitle: Demo\nentry: web/missing.html",
    "version: [",
  ])(
    "rejects malformed, remote, unsafe or missing entries (%#)",
    async (yaml) => {
      await expect(
        loadWebApp(await makeBundle({ "app.yaml": yaml })),
      ).rejects.toThrow();
    },
  );

  it("rejects invalid UTF-8 HTML, oversized payloads, file count limits, and cancellation", async () => {
    await expect(
      loadWebApp(
        await makeBundle({ "web/index.html": new Uint8Array([0xff, 0xfe]) }),
      ),
    ).rejects.toThrow(/valid UTF-8/);

    await expect(
      loadWebApp(await makeBundle({ "app.yaml": "x".repeat(64 * 1024 + 1) })),
    ).rejects.toThrow();

    await expect(
      loadWebApp(
        await makeBundle({ "web/big.js": new Uint8Array(MAX_FILE_BYTES + 1) }),
      ),
    ).rejects.toThrow();

    const tooLargeTotal: Record<string, Uint8Array> = {};
    for (let i = 0; i < Math.ceil(MAX_TOTAL_BYTES / MAX_FILE_BYTES) + 1; i++) {
      tooLargeTotal[`web/f${String(i)}.png`] = new Uint8Array(MAX_FILE_BYTES);
    }
    await expect(loadWebApp(await makeBundle(tooLargeTotal))).rejects.toThrow();

    const tooMany = Object.fromEntries(
      Array.from({ length: MAX_FILES }, (_, i) => [`web/${String(i)}.js`, ""]),
    );
    await expect(loadWebApp(await makeBundle(tooMany))).rejects.toThrow(
      /static files/,
    );

    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(
      loadWebApp(await makeBundle(), { signal: controller.signal }),
    ).rejects.toThrow("cancelled");

    const active = new AbortController();
    const bundle = await makeBundle();
    await expect(
      loadWebApp(
        {
          ...bundle,
          readFile() {
            active.abort();
            return Promise.resolve(streamOf(""));
          },
        },
        { signal: active.signal },
      ),
    ).rejects.toThrow(/aborted/i);
  });
});
