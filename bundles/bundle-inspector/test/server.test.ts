import { KernelApiError, type KernelClient } from "@ipab/kernel-client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  createBundleInspectorKernelApp,
  createBundleInspectorMcpServer,
  createBundleInspectorServerForKernel,
  createLocalAppAssetReader,
  okResult,
  parseInspectorArgv,
  readUiAssetChunk,
  resolveFallbackAppCid,
  stripIpabHostMarkers,
} from "../src/server/app.js";
import {
  BundleInspectorService,
  classifyInspectorError,
  combineAbortSignals,
  type InspectorKernelClient,
} from "../src/server/service.js";
import {
  INSPECTOR_ASSET_DIR,
  InspectorToolError,
  MAX_JSON_RPC_MESSAGE_BYTES,
  MAX_SLICE_BYTES,
  listChildrenInputSchema,
} from "../src/shared/model.js";

const SAMPLE_CID =
  "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const SAMPLE_APP_CID =
  "bafybeihkoviema7g3gxyt6la7vd5ho32ictqbilu3wnlo3rs7ewhnp7lly";

function createMockKernelClient(
  overrides: Partial<InspectorKernelClient> = {},
): InspectorKernelClient {
  return {
    content: {
      inspect: vi.fn(() =>
        Promise.resolve({
          rootCid: SAMPLE_CID,
          cid: SAMPLE_CID,
          node: {
            kind: "bundle" as const,
            entries: 2,
            tid: "bafybeihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku",
            manifestCid:
              "bafybeibml5uieyxa5tufngvg7fgwbkwvlsuntwbxgtskoqynbt7wlchmfm",
            manifest: {
              title: "Demo Bundle",
              description: "Read-only test bundle",
              entry: "index.md",
              type: "demo.v1",
              preview: null,
            },
          },
        }),
      ),
      list: vi.fn(() =>
        Promise.resolve({
          rootCid: SAMPLE_CID,
          cid: SAMPLE_CID,
          entries: [
            { name: "index.md", cid: "bafkreia1", kind: "file" as const },
            { name: "sub", cid: "bafybeia2", kind: "directory" as const },
          ],
          next: "sub",
        }),
      ),
      stat: vi.fn(),
    },
    downloadFile: vi.fn(() =>
      Promise.resolve({
        status: 206 as const,
        rootCid: SAMPLE_CID,
        nodeCid: "bafkreia1",
        etag: '"bafkreia1"',
        acceptRanges: "bytes",
        contentLength: 5,
        contentRange: "bytes 0-4/5",
        stream: Readable.from([Buffer.from("hello")]),
      }),
    ),
    ...overrides,
  } as unknown as InspectorKernelClient;
}

describe("BundleInspectorService", { tags: ["unit", "mock"] }, () => {
  it("inspects bundle, directory (missing & corrupt manifest), file, and block roots", async () => {
    const bundleClient = createMockKernelClient();
    const bundleSvc = new BundleInspectorService({
      client: bundleClient,
      rootCid: SAMPLE_CID,
    });
    const bundleRoot = await bundleSvc.inspectRoot();
    expect(bundleRoot.kind).toBe("bundle");
    expect(bundleRoot.readOnly).toBe(true);
    expect(bundleRoot.title).toBe("Demo Bundle");
    expect(bundleRoot.manifestDiagnostic.status).toBe("valid");

    const corruptClient = createMockKernelClient({
      content: {
        inspect: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: SAMPLE_CID,
            node: {
              kind: "directory" as const,
              entries: 1,
              invalidManifest: true,
            },
          }),
        ),
        list: vi.fn(),
        stat: vi.fn(),
      } as unknown as InspectorKernelClient["content"],
      downloadFile: vi.fn(() =>
        Promise.resolve({
          status: 206 as const,
          rootCid: SAMPLE_CID,
          nodeCid: "bafkreimanifest",
          etag: '"e-manifest"',
          acceptRanges: "bytes",
          contentLength: 12,
          contentRange: "bytes 0-11/12",
          stream: Readable.from([Buffer.from("title: [bad\n")]),
        }),
      ),
    });
    const corruptRoot = await new BundleInspectorService({
      client: corruptClient,
      rootCid: SAMPLE_CID,
    }).inspectRoot();
    expect(corruptRoot.kind).toBe("directory");
    expect(corruptRoot.manifestDiagnostic.status).toBe("corrupt");
    expect(corruptRoot.manifestDiagnostic.rawPreview).toContain("title: [bad");

    // Corrupt manifest with binary bytes -> hex preview; failing downloadFile -> null preview
    const binaryCorruptClient = createMockKernelClient({
      content: corruptClient.content,
      downloadFile: vi.fn(() =>
        Promise.resolve({
          status: 206 as const,
          rootCid: SAMPLE_CID,
          nodeCid: "bafkreimanifest",
          etag: '"e2"',
          acceptRanges: "bytes",
          contentLength: 4,
          contentRange: "bytes 0-3/4",
          stream: Readable.from([new Uint8Array([0xff, 0x00, 0xfe, 0x01])]),
        }),
      ),
    });
    const binaryCorrupt = await new BundleInspectorService({
      client: binaryCorruptClient,
      rootCid: SAMPLE_CID,
    }).inspectRoot();
    expect(binaryCorrupt.manifestDiagnostic.rawPreview).toContain(
      "ff 00 fe 01",
    );

    const unreadableCorruptClient = createMockKernelClient({
      content: corruptClient.content,
      downloadFile: vi.fn(() => {
        return Promise.reject(new Error("manifest unreadable"));
      }),
    });
    const unreadableCorrupt = await new BundleInspectorService({
      client: unreadableCorruptClient,
      rootCid: SAMPLE_CID,
    }).inspectRoot();
    expect(unreadableCorrupt.manifestDiagnostic.rawPreview).toBeNull();

    const plainDirClient = createMockKernelClient({
      content: {
        inspect: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: SAMPLE_CID,
            node: {
              kind: "directory" as const,
              entries: 3,
              invalidManifest: false,
            },
          }),
        ),
        list: vi.fn(),
        stat: vi.fn(),
      } as unknown as InspectorKernelClient["content"],
    });
    const plainDir = await new BundleInspectorService({
      client: plainDirClient,
      rootCid: SAMPLE_CID,
    }).inspectRoot();
    expect(plainDir.manifestDiagnostic.status).toBe("missing");

    for (const kind of ["file", "block"] as const) {
      const leafClient = createMockKernelClient({
        content: {
          inspect: vi.fn(() =>
            Promise.resolve({
              rootCid: SAMPLE_CID,
              cid: SAMPLE_CID,
              node:
                kind === "file"
                  ? { kind: "file" as const, size: "42" }
                  : {
                      kind: "block" as const,
                      codec: "raw" as const,
                      size: "16",
                    },
            }),
          ),
          list: vi.fn(),
          stat: vi.fn(),
        } as unknown as InspectorKernelClient["content"],
      });
      const leaf = await new BundleInspectorService({
        client: leafClient,
        rootCid: SAMPLE_CID,
      }).inspectRoot();
      expect(leaf.kind).toBe(kind);
      expect(leaf.size).toBe(kind === "file" ? "42" : "16");
    }
  });

  it("lists children with normalized paths and pagination", async () => {
    const client = createMockKernelClient();
    const svc = new BundleInspectorService({ client, rootCid: SAMPLE_CID });
    const page = await svc.listChildren({
      path: "nested/",
      cursor: null,
      limit: 50,
    });
    expect(page.path).toBe("nested");
    expect(page.entries[0]?.path).toBe("nested/index.md");
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBe("sub");

    await expect(
      svc.listChildren({ path: "", cursor: null, limit: 101 }),
    ).rejects.toThrow(InspectorToolError);
  });

  it("reads bounded slices (206, 200, EOF, binary hex, UTF-8 split) and rejects directories", async () => {
    // 206 partial content with multi-byte UTF-8 boundary split
    const splitClient = createMockKernelClient({
      content: {
        inspect: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: "bafkreifile",
            node: { kind: "file" as const, size: "10" },
          }),
        ),
        list: vi.fn(),
        stat: vi.fn(),
      } as unknown as InspectorKernelClient["content"],
      downloadFile: vi.fn(() =>
        Promise.resolve({
          status: 206 as const,
          rootCid: SAMPLE_CID,
          nodeCid: "bafkreifile",
          etag: '"e-file"',
          acceptRanges: "bytes",
          contentLength: 3,
          contentRange: "bytes 0-2/10",
          stream: Readable.from([Buffer.from([0x41, 0xe4, 0xbd])]),
        }),
      ),
    });
    const splitSvc = new BundleInspectorService({
      client: splitClient,
      rootCid: SAMPLE_CID,
    });
    const slice = await splitSvc.readSlice({
      path: "a.txt",
      offset: 0,
      length: 3,
    });
    expect(slice.encoding).toBe("utf-8");
    expect(slice.text).toBe("A");
    expect(slice.actualLength).toBe(1);
    expect(slice.nextOffset).toBe(1);
    expect(slice.truncated).toBe(true);

    // Offset >= totalLength returns empty without calling downloadFile
    const eof = await splitSvc.readSlice({
      path: "a.txt",
      offset: 10,
      length: 16,
    });
    expect(eof.actualLength).toBe(0);
    expect(eof.truncated).toBe(false);

    // Invalid offset / length rejected
    await expect(
      splitSvc.readSlice({ path: "a.txt", offset: -1, length: 4 }),
    ).rejects.toThrow(InspectorToolError);
    await expect(
      splitSvc.readSlice({ path: "a.txt", offset: 0, length: 0 }),
    ).rejects.toThrow(InspectorToolError);
    await expect(
      splitSvc.readSlice({ path: "a.txt", offset: 0, length: 999_999 }),
    ).rejects.toThrow(InspectorToolError);

    // Non-safe-integer size + explicit AbortSignal + multi-chunk Uint8Array stream
    const ac = new AbortController();
    const bigSizeClient = createMockKernelClient({
      content: {
        inspect: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: "bafkreifile",
            node: { kind: "file" as const, size: "99999999999999999999" },
          }),
        ),
        list: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: SAMPLE_CID,
            entries: [],
            next: null,
          }),
        ),
        stat: vi.fn(),
      } as unknown as InspectorKernelClient["content"],
      downloadFile: vi.fn(() =>
        Promise.resolve({
          status: 206 as const,
          rootCid: SAMPLE_CID,
          nodeCid: "bafkreifile",
          etag: '"e-big"',
          acceptRanges: "bytes",
          contentLength: 6,
          contentRange: "bytes 0-5/6",
          stream: Readable.from([
            new Uint8Array([0x68, 0x69]),
            new Uint8Array([0x21]),
          ]),
        }),
      ),
    });
    const bigSvc = new BundleInspectorService({
      client: bigSizeClient,
      rootCid: SAMPLE_CID,
    });
    await bigSvc.inspectRoot(ac.signal);
    await bigSvc.listChildren({ path: "", cursor: null, limit: 10 }, ac.signal);
    const multiSlice = await bigSvc.readSlice(
      { path: "a.txt", offset: 0, length: 10 },
      ac.signal,
    );
    expect(multiSlice.totalLength).toBeNull();
    expect(multiSlice.text).toBe("hi!");

    // WI111 regression: 16384 ASCII 'A' bytes then NUL -> offset 16384 slice
    // detects binary and populates hexPreview with the first 256 bytes of the file.
    const lateBinaryBytes = new Uint8Array(16_385);
    lateBinaryBytes.fill(0x41, 0, 16_384);
    lateBinaryBytes[16_384] = 0x00;
    const lateBinaryClient = createMockKernelClient({
      content: {
        inspect: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: "bafkreilatebin",
            node: {
              kind: "file" as const,
              size: String(lateBinaryBytes.length),
            },
          }),
        ),
        list: vi.fn(),
        stat: vi.fn(),
      } as unknown as InspectorKernelClient["content"],
      downloadFile: vi.fn(
        (opts: Parameters<InspectorKernelClient["downloadFile"]>[0]) => {
          const range =
            opts.range &&
            typeof opts.range === "object" &&
            "start" in opts.range
              ? opts.range
              : undefined;
          const start = range ? Number(range.start) : 0;
          const end = Math.min(
            range?.end !== undefined
              ? Number(range.end)
              : lateBinaryBytes.length - 1,
            lateBinaryBytes.length - 1,
          );
          const chunk = lateBinaryBytes.subarray(start, end + 1);
          return Promise.resolve({
            status: 206 as const,
            rootCid: SAMPLE_CID,
            nodeCid: "bafkreilatebin",
            etag: '"e-latebin"',
            acceptRanges: "bytes",
            contentLength: chunk.length,
            contentRange: `bytes ${String(start)}-${String(end)}/${String(lateBinaryBytes.length)}`,
            stream: Readable.from([Buffer.from(chunk)]),
          });
        },
      ),
    });
    const lateBinarySvc = new BundleInspectorService({
      client: lateBinaryClient,
      rootCid: SAMPLE_CID,
    });
    const firstChunk = await lateBinarySvc.readSlice({
      path: "late.dat",
      offset: 0,
      length: 16_384,
    });
    expect(firstChunk.encoding).toBe("utf-8");
    expect(firstChunk.hexPreview).toBeNull();
    expect(firstChunk.nextOffset).toBe(16_384);

    const secondChunk = await lateBinarySvc.readSlice({
      path: "late.dat",
      offset: 16_384,
      length: 16_384,
    });
    expect(secondChunk.encoding).toBe("binary");
    expect(secondChunk.text).toBeNull();
    expect(secondChunk.hexPreview).not.toBeNull();
    expect(secondChunk.hexPreview).toContain(
      "00000000  41 41 41 41 41 41 41 41  41 41 41 41 41 41 41 41  |AAAAAAAAAAAAAAAA|",
    );
    expect(secondChunk.hexPreview).toContain("000000f0");
    expect(eof.nextOffset).toBeNull();

    // Binary file hex preview at offset 0
    const binClient = createMockKernelClient({
      content: {
        inspect: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: "bafkreibin",
            node: { kind: "block" as const, codec: "raw" as const, size: "4" },
          }),
        ),
        list: vi.fn(),
        stat: vi.fn(),
      } as unknown as InspectorKernelClient["content"],
      downloadFile: vi.fn(() =>
        Promise.resolve({
          status: 200 as const,
          rootCid: SAMPLE_CID,
          nodeCid: "bafkreibin",
          etag: '"e-bin"',
          acceptRanges: "none",
          contentLength: 4,
          contentRange: null,
          stream: Readable.from([Buffer.from([0x89, 0x50, 0x00, 0x47])]),
        }),
      ),
    });
    const binSlice = await new BundleInspectorService({
      client: binClient,
      rootCid: SAMPLE_CID,
    }).readSlice({ path: "", offset: 0, length: 4 });
    expect(binSlice.encoding).toBe("binary");
    expect(binSlice.hexPreview).toContain("89 50 00 47");

    // 200 unranged stream exceeding 256 KiB cap is rejected and stream destroyed
    const bigStream = Readable.from([Buffer.alloc(1024)]);
    const bigClient = createMockKernelClient({
      content: {
        inspect: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: "bafkreibig",
            node: { kind: "file" as const, size: "1000000" },
          }),
        ),
        list: vi.fn(),
        stat: vi.fn(),
      } as unknown as InspectorKernelClient["content"],
      downloadFile: vi.fn(() =>
        Promise.resolve({
          status: 200 as const,
          rootCid: SAMPLE_CID,
          nodeCid: "bafkreibig",
          etag: '"e-big"',
          acceptRanges: "none",
          contentLength: 1000000,
          contentRange: null,
          stream: bigStream,
        }),
      ),
    });
    await expect(
      new BundleInspectorService({
        client: bigClient,
        rootCid: SAMPLE_CID,
      }).readSlice({ path: "big.bin", offset: 300_000, length: 16 }),
    ).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
    expect(bigStream.destroyed).toBe(true);

    // 200 full stream with non-zero offset spanning multiple chunks
    const multiChunkClient = createMockKernelClient({
      content: {
        inspect: vi.fn(() =>
          Promise.resolve({
            rootCid: SAMPLE_CID,
            cid: "bafkreimulti",
            node: { kind: "file" as const, size: "12" },
          }),
        ),
        list: vi.fn(),
        stat: vi.fn(),
      } as unknown as InspectorKernelClient["content"],
      downloadFile: vi.fn(() =>
        Promise.resolve({
          status: 200 as const,
          rootCid: SAMPLE_CID,
          nodeCid: "bafkreimulti",
          etag: '"e-multi"',
          acceptRanges: "none",
          contentLength: 12,
          contentRange: null,
          stream: Readable.from([
            Buffer.from("abcd"),
            Buffer.from("efgh"),
            Buffer.from("ijkl"),
          ]),
        }),
      ),
    });
    const skipped = await new BundleInspectorService({
      client: multiChunkClient,
      rootCid: SAMPLE_CID,
    }).readSlice({ path: "multi.txt", offset: 5, length: 4 });
    expect(skipped.text).toBe("fghi");
    expect(skipped.nextOffset).toBe(9);
    expect(skipped.truncated).toBe(true);

    // Rejects directory slice & invalid length
    const dirSvc = new BundleInspectorService({
      client: createMockKernelClient(),
      rootCid: SAMPLE_CID,
    });
    await expect(
      dirSvc.readSlice({ path: "", offset: 0, length: 16 }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_KIND" });
    await expect(
      dirSvc.readSlice({ path: "", offset: -1, length: 16 }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      dirSvc.readSlice({ path: "", offset: 0, length: MAX_SLICE_BYTES + 1 }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("classifies errors and combines abort signals", () => {
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    expect(combineAbortSignals(undefined, ac2.signal)).toBe(ac2.signal);
    expect(combineAbortSignals(ac1.signal, undefined)).toBe(ac1.signal);
    const combined = combineAbortSignals(ac1.signal, ac2.signal);
    ac2.abort();
    expect(combined?.aborted).toBe(true);

    expect(classifyInspectorError(new Error("boom"), combined).code).toBe(
      "ABORTED",
    );
    expect(
      classifyInspectorError(
        new KernelApiError({
          httpStatus: 404,
          code: "content.notFound",
          message: "missing",
          detail: null,
        }),
      ).code,
    ).toBe("NOT_FOUND");
    expect(
      classifyInspectorError(
        new KernelApiError({
          httpStatus: 400,
          code: "protocol.invalidRequest",
          message: "bad",
          detail: null,
        }),
      ).code,
    ).toBe("INVALID_ARGUMENT");
    expect(
      classifyInspectorError(
        new KernelApiError({
          httpStatus: 503,
          code: "storage.full",
          message: "down",
          detail: null,
        }),
      ).code,
    ).toBe("KERNEL_UNAVAILABLE");
    expect(classifyInspectorError("plain string").code).toBe("INTERNAL_ERROR");

    const parsedBad = listChildrenInputSchema.safeParse({ limit: 0 });
    expect(parsedBad.success).toBe(false);
    if (!parsedBad.success) {
      expect(classifyInspectorError(parsedBad.error).code).toBe(
        "INVALID_ARGUMENT",
      );
    }
    const abortErr = new Error("aborted");
    abortErr.name = "AbortError";
    expect(classifyInspectorError(abortErr).code).toBe("ABORTED");
    expect(combineAbortSignals(undefined, undefined)).toBeUndefined();
    const preAborted = new AbortController();
    preAborted.abort();
    expect(combineAbortSignals(preAborted.signal, ac2.signal)?.aborted).toBe(
      true,
    );
  });
});

describe(
  "BundleInspector MCP server & argv",
  { tags: ["unit", "mock"] },
  () => {
    it("parses argv, strips --ipab-* host markers, and validates target CID", () => {
      expect(
        stripIpabHostMarkers([
          "--ipab-read-only",
          "--ipab-run-id=123",
          SAMPLE_CID,
        ]),
      ).toEqual([SAMPLE_CID]);

      const parsed = parseInspectorArgv([
        "--ipab-read-only",
        "--ipab-run-id=r1",
        "--app-cid",
        SAMPLE_APP_CID,
        SAMPLE_CID,
      ]);
      expect(parsed).toEqual({ rootCid: SAMPLE_CID, appCid: SAMPLE_APP_CID });
      expect(
        parseInspectorArgv([
          "--read-only",
          "--readonly",
          "--read-only=true",
          "--readonly=true",
          `--app-cid=${SAMPLE_APP_CID}`,
          SAMPLE_CID,
        ]),
      ).toEqual({ rootCid: SAMPLE_CID, appCid: SAMPLE_APP_CID });

      expect(() => parseInspectorArgv(["--app-cid"])).toThrow(
        /Missing CID value/,
      );
      expect(() =>
        parseInspectorArgv(["--app-cid", "bad-cid", SAMPLE_CID]),
      ).toThrow(/not a valid CID/);
      expect(() => parseInspectorArgv([])).toThrow(InspectorToolError);
      expect(() => parseInspectorArgv([SAMPLE_CID, SAMPLE_APP_CID])).toThrow(
        InspectorToolError,
      );
      expect(() => parseInspectorArgv(["--unknown", SAMPLE_CID])).toThrow(
        InspectorToolError,
      );
      expect(() => parseInspectorArgv(["not-a-cid"])).toThrow(
        InspectorToolError,
      );
    });

    it("keeps optional target name separate from the pinned root CID", () => {
      expect(
        parseInspectorArgv([SAMPLE_CID, "--target-name=good.yaml"]),
      ).toEqual({
        rootCid: SAMPLE_CID,
        appCid: null,
        targetName: "good.yaml",
      });
      expect(
        parseInspectorArgv([
          SAMPLE_CID,
          "--ipab-target-name=notes.txt",
          "--target-name=good.yaml",
        ]),
      ).toEqual({
        rootCid: SAMPLE_CID,
        appCid: null,
        targetName: "notes.txt",
      });
      expect(() =>
        parseInspectorArgv([SAMPLE_CID, "--target-name=dir/good.yaml"]),
      ).toThrow(/single filename/);
      expect(() =>
        parseInspectorArgv([
          SAMPLE_CID,
          "--ipab-target-name=good.yaml",
          "--ipab-target-name=notes.txt",
        ]),
      ).toThrow(/single filename/);
    });

    it("resolves fallback appCid from env or session markers", async () => {
      const client = {
        session: {
          list: vi.fn(() =>
            Promise.resolve({
              processes: [
                {
                  appCid: SAMPLE_APP_CID,
                  argv: ["--ipab-run-id=run-1", SAMPLE_CID],
                  state: { kind: "running" },
                },
              ],
            }),
          ),
        },
      } as unknown as KernelClient;

      expect(
        await resolveFallbackAppCid({
          client,
          argv: [SAMPLE_CID],
          env: { IPAB_APP_CID: SAMPLE_APP_CID },
        }),
      ).toBe(SAMPLE_APP_CID);

      expect(
        await resolveFallbackAppCid({
          client,
          argv: ["--ipab-run-id=run-1", SAMPLE_CID],
          env: {},
        }),
      ).toBe(SAMPLE_APP_CID);

      // Activity marker, exact argv match, and failure/ambiguity fallbacks
      const activityClient = {
        session: {
          list: vi.fn(() =>
            Promise.resolve({
              processes: [
                {
                  appCid: SAMPLE_APP_CID,
                  argv: ["--ipab-activity-id=act-9", SAMPLE_CID],
                  state: { kind: "running" },
                },
              ],
            }),
          ),
        },
      } as unknown as KernelClient;
      expect(
        await resolveFallbackAppCid({
          client: activityClient,
          argv: ["--ipab-activity-id=act-9", SAMPLE_CID],
          env: { IPAB_APP_CID: "bad-cid" },
        }),
      ).toBe(SAMPLE_APP_CID);
      expect(
        await resolveFallbackAppCid({
          client: activityClient,
          argv: ["--ipab-activity-id=act-9", SAMPLE_CID],
          env: {},
        }),
      ).toBe(SAMPLE_APP_CID);

      const exactArgvClient = {
        session: {
          list: vi.fn(() =>
            Promise.resolve({
              processes: [
                {
                  appCid: SAMPLE_APP_CID,
                  argv: [SAMPLE_CID],
                  state: { kind: "exited" },
                },
              ],
            }),
          ),
        },
      } as unknown as KernelClient;
      expect(
        await resolveFallbackAppCid({
          client: exactArgvClient,
          argv: [SAMPLE_CID],
          env: {},
        }),
      ).toBe(SAMPLE_APP_CID);

      const failingClient = {
        session: {
          list: vi.fn(() => {
            return Promise.reject(new Error("kernel down"));
          }),
        },
      } as unknown as KernelClient;
      expect(
        await resolveFallbackAppCid({
          client: failingClient,
          argv: [SAMPLE_CID],
          env: {},
        }),
      ).toBeNull();

      const invalidCidClient = {
        session: {
          list: vi.fn(() =>
            Promise.resolve({
              processes: [
                {
                  appCid: "not-a-cid",
                  argv: [SAMPLE_CID],
                  state: { kind: "running" },
                },
              ],
            }),
          ),
        },
      } as unknown as KernelClient;
      expect(
        await resolveFallbackAppCid({
          client: invalidCidClient,
          argv: [SAMPLE_CID],
          env: {},
        }),
      ).toBeNull();

      const ambiguousClient = {
        session: {
          list: vi.fn(() =>
            Promise.resolve({
              processes: [
                {
                  appCid: SAMPLE_APP_CID,
                  argv: [SAMPLE_CID],
                  state: { kind: "running" },
                },
                {
                  appCid: SAMPLE_CID,
                  argv: [SAMPLE_CID],
                  state: { kind: "running" },
                },
              ],
            }),
          ),
        },
      } as unknown as KernelClient;
      const ac = new AbortController();
      expect(
        await resolveFallbackAppCid({
          client: ambiguousClient,
          argv: [SAMPLE_CID],
          env: {},
          signal: ac.signal,
        }),
      ).toBeNull();
    });

    it("reads local assets and UI chunks and enforces JSON-RPC size budget", async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "bi-asset-"));
      try {
        await writeFile(path.join(dir, "hello.txt"), "world", "utf8");
        const ac = new AbortController();
        const reader = createLocalAppAssetReader(dir, ac.signal);
        const bytes = await reader("hello.txt", {
          signal: new AbortController().signal,
        });
        expect(Buffer.from(bytes).toString("utf8")).toBe("world");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }

      const mockAssetReader = (assetPath: string): Promise<Uint8Array> => {
        if (assetPath === `${INSPECTOR_ASSET_DIR}/ui-manifest.json`) {
          return Promise.resolve(
            new TextEncoder().encode(
              JSON.stringify({ chunked: true, count: 2, totalBytes: 10 }),
            ),
          );
        }
        if (assetPath === `${INSPECTOR_ASSET_DIR}/ui-chunk-0.b64`) {
          return Promise.resolve(new TextEncoder().encode("aGVsbG8="));
        }
        return Promise.reject(new Error("missing"));
      };
      const chunk = await readUiAssetChunk(
        0,
        mockAssetReader,
        new AbortController().signal,
      );
      expect(chunk).toEqual({
        part: 0,
        count: 2,
        totalBytes: 10,
        dataBase64: "aGVsbG8=",
      });
      await expect(readUiAssetChunk(5, mockAssetReader)).rejects.toThrow(
        InspectorToolError,
      );
      await expect(
        readUiAssetChunk(0, () =>
          Promise.resolve(JSON.stringify({ chunked: false })),
        ),
      ).rejects.toThrow(InspectorToolError);
      await expect(
        readUiAssetChunk(0, () => Promise.resolve("not-json")),
      ).rejects.toThrow(SyntaxError);
      await expect(
        readUiAssetChunk(0, () =>
          Promise.resolve(JSON.stringify({ chunked: true, count: 0 })),
        ),
      ).rejects.toThrow(InspectorToolError);

      expect(() =>
        okResult({ big: "x".repeat(MAX_JSON_RPC_MESSAGE_BYTES) }),
      ).toThrow(InspectorToolError);
    });

    it("reports the launch filename through MCP without using it to address the root slice", async () => {
      const base = createMockKernelClient();
      const mockKernel = {
        ...base,
        content: {
          ...base.content,
          inspect: vi.fn(() =>
            Promise.resolve({
              rootCid: SAMPLE_CID,
              cid: SAMPLE_CID,
              node: { kind: "file" as const, size: "5" },
            }),
          ),
        },
      } as unknown as KernelClient;
      const argv = [SAMPLE_CID, "--ipab-target-name=good.yaml"];
      const server = await createBundleInspectorServerForKernel({
        argv,
        appCid: SAMPLE_APP_CID,
        kernel: { client: mockKernel, argv },
      });
      const client = new Client({ name: "test-client", version: "0.0.0" });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      try {
        const root = await client.callTool({ name: "inspect_root" });
        expect(root.isError).not.toBe(true);
        expect(root.structuredContent).toMatchObject({
          kind: "file",
          readOnly: true,
          targetName: "good.yaml",
        });
        const slice = await client.callTool({
          name: "read_slice",
          arguments: { path: "", offset: 0, length: 5 },
        });
        expect(slice.isError).not.toBe(true);
        expect(slice.structuredContent).toMatchObject({
          path: "",
          text: "hello",
        });
        expect(base.downloadFile).toHaveBeenCalledWith(
          expect.objectContaining({ target: { root: SAMPLE_CID, path: "/" } }),
        );
      } finally {
        await Promise.all([client.close(), server.close()]);
      }
    });

    it("registers strictly read-only tools and serves MCP calls over InMemoryTransport", async () => {
      const baseClient = createMockKernelClient();
      const service = new BundleInspectorService({
        client: createMockKernelClient({
          content: {
            ...baseClient.content,
            inspect: vi.fn(
              async (req: { target: { root: string; path: string } }) =>
                req.target.path.endsWith("index.md")
                  ? {
                      rootCid: SAMPLE_CID,
                      cid: "bafkreia1",
                      node: { kind: "file" as const, size: "5" },
                    }
                  : baseClient.content.inspect(req),
            ),
          } as unknown as InspectorKernelClient["content"],
        }),
        rootCid: SAMPLE_CID,
      });
      const server = createBundleInspectorMcpServer({ service });
      const client = new Client({ name: "test-client", version: "0.0.0" });
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await Promise.all([
        server.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      try {
        const tools = await client.listTools();
        const names = tools.tools.map((t) => t.name).sort();
        expect(names).toEqual([
          "inspect_root",
          "list_children",
          "read_slice",
          "ui_asset_chunk",
        ]);
        for (const tool of tools.tools) {
          expect(tool.annotations?.readOnlyHint).toBe(true);
        }

        const rootRes = await client.callTool({
          name: "inspect_root",
          arguments: {},
        });
        expect(rootRes.isError).not.toBe(true);
        expect((rootRes.structuredContent as { rootCid: string }).rootCid).toBe(
          SAMPLE_CID,
        );

        const listRes = await client.callTool({
          name: "list_children",
          arguments: { path: "", limit: 10 },
        });
        expect(listRes.isError).not.toBe(true);

        const errRes = await client.callTool({
          name: "list_children",
          arguments: { path: "../escape", limit: 10 },
        });
        expect(errRes.isError).toBe(true);

        const sliceRes = await client.callTool({
          name: "read_slice",
          arguments: { path: "index.md", offset: 0, length: 64 },
        });
        expect(sliceRes.isError).not.toBe(true);

        const badSlice = await client.callTool({
          name: "read_slice",
          arguments: { path: "", offset: 0, length: 16 },
        });
        expect(badSlice.isError).toBe(true);

        const badChunk = await client.callTool({
          name: "ui_asset_chunk",
          arguments: { part: 0 },
        });
        expect(badChunk.isError).toBe(true);

        // Server with readAppAsset + failing inspect_root
        const failingService = new BundleInspectorService({
          client: createMockKernelClient({
            content: {
              inspect: vi.fn(() => {
                return Promise.reject(new Error("boom"));
              }),
              list: vi.fn(),
              stat: vi.fn(),
            } as unknown as InspectorKernelClient["content"],
          }),
          rootCid: SAMPLE_CID,
        });
        const serverWithAssets = createBundleInspectorMcpServer({
          service: failingService,
          readAppAsset: (assetPath) =>
            Promise.resolve(
              new TextEncoder().encode(
                assetPath.endsWith("ui-manifest.json")
                  ? JSON.stringify({ chunked: true, count: 1, totalBytes: 4 })
                  : "dGVzdA==",
              ),
            ),
        });
        const client2 = new Client({ name: "test-client-2", version: "0.0.0" });
        const [ct2, st2] = InMemoryTransport.createLinkedPair();
        await Promise.all([
          serverWithAssets.connect(st2),
          client2.connect(ct2),
        ]);
        try {
          const failRoot = await client2.callTool({
            name: "inspect_root",
            arguments: {},
          });
          expect(failRoot.isError).toBe(true);
          const okChunk = await client2.callTool({
            name: "ui_asset_chunk",
            arguments: { part: 0 },
          });
          expect(okChunk.isError).not.toBe(true);
        } finally {
          await Promise.all([client2.close(), serverWithAssets.close()]);
        }

        const kernelApp = createBundleInspectorKernelApp();
        expect(typeof kernelApp).toBe("object");
        const mockKernelClient = {
          ...createMockKernelClient(),
          session: { list: vi.fn(() => Promise.resolve({ processes: [] })) },
        } as unknown as KernelClient;
        const srvWithAppCid = await createBundleInspectorServerForKernel({
          argv: [SAMPLE_CID],
          appCid: SAMPLE_APP_CID,
          kernel: { client: mockKernelClient, argv: [SAMPLE_CID] },
        });
        expect(srvWithAppCid).toBeDefined();
        const srvLocalFallback = await createBundleInspectorServerForKernel({
          argv: [SAMPLE_CID],
          kernel: {
            client: mockKernelClient,
            argv: [SAMPLE_CID],
            signal: new AbortController().signal,
          },
        });
        expect(srvLocalFallback).toBeDefined();
      } finally {
        await Promise.all([client.close(), server.close()]);
      }
    });
  },
);
