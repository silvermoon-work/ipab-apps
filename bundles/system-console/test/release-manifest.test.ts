import { encodeBundleCar, memoryTree } from "@ipab/bundle-builder";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareSemver,
  OFFICIAL_RELEASE_DOWNLOAD_PREFIX,
  parseReleaseManifestJson,
  projectReleaseManifest,
  verifyReleaseManifestReadback,
} from "../../../scripts/lib/release-manifest.mjs";

const BUNDLES_ROOT = resolve(import.meta.dirname, "..", "..");

async function buildTempAppCarBytes(opts: {
  readonly name?: string;
  readonly version?: string;
  readonly kernelAbi?: string;
  readonly includeSystemApp?: boolean;
  readonly extraBody?: string;
}): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const files = new Map<string, Uint8Array>([
    [
      ".bundle.yaml",
      enc.encode(
        `title: ${JSON.stringify(opts.name ?? "system-console")}\ntype: .bundle-type.yaml\nentry: "app.json"\n`,
      ),
    ],
    [
      ".bundle-type.yaml",
      enc.encode("contentType: application/json\nschema:\n  type: object\n"),
    ],
    [
      "app.json",
      enc.encode(`${JSON.stringify({ body: opts.extraBody ?? "ok" })}\n`),
    ],
  ]);
  if (opts.includeSystemApp !== false) {
    files.set(
      "resources/system-app.json",
      enc.encode(
        `${JSON.stringify(
          {
            format: 1,
            name: opts.name ?? "system-console",
            version: opts.version ?? "0.1.0",
            kernelAbi: opts.kernelAbi ?? "^1.0.0",
            bindings: [],
          },
          null,
          2,
        )}\n`,
      ),
    );
  }
  const encoded = await encodeBundleCar(memoryTree(files));
  const chunks: Uint8Array[] = [];
  for await (const chunk of encoded.stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

describe(
  "release-manifest.json multi-version projection",
  { tags: ["unit"] },
  () => {
    it("projects all 5 built official System App CARs deterministically", async () => {
      const bundleNames = [
        "bundle-inspector",
        "system-console",
        "template-viewer",
        "webapp-viewer",
        "wiki-viewer",
      ];
      const releases = bundleNames.map((name) => ({
        tag: `${name}@0.1.0`,
        assetName: `app.${name}.car`,
        url: `${OFFICIAL_RELEASE_DOWNLOAD_PREFIX}${name}@0.1.0/app.${name}.car`,
        carPath: join(BUNDLES_ROOT, name, "dist", "app.car"),
        draft: false,
        prerelease: false,
      }));

      const first = await projectReleaseManifest({ releases });
      const second = await projectReleaseManifest({
        releases: [...releases].reverse(),
      });

      expect(first.json).toBe(second.json);
      expect(first.sha256).toBe(second.sha256);
      expect(first.excluded).toEqual([]);
      expect(Object.keys(first.manifest.apps)).toEqual(bundleNames);

      for (const name of bundleNames) {
        const entries = first.manifest.apps[name] ?? [];
        expect(entries).toHaveLength(1);
        expect(entries[0]?.cid).toMatch(/^bafy/);
        expect(entries[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(entries[0]?.url).toBe(
          `${OFFICIAL_RELEASE_DOWNLOAD_PREFIX}${name}@0.1.0/app.${name}.car`,
        );
      }

      const verified = verifyReleaseManifestReadback({
        expectedJson: first.json,
        readbackJson: second.json,
      });
      expect(verified.sha256).toBe(first.sha256);
    });

    it("retains multiple versions sorted descending, excludes legacy CARs without system-app.json, and enforces immutability & non-regression", async () => {
      const carV1 = await buildTempAppCarBytes({
        name: "system-console",
        version: "0.1.0",
        kernelAbi: "^1.0.0",
        extraBody: "v1",
      });
      const carV2 = await buildTempAppCarBytes({
        name: "system-console",
        version: "0.2.0",
        kernelAbi: "^1.0.0",
        extraBody: "v2",
      });
      const carV1Mutated = await buildTempAppCarBytes({
        name: "system-console",
        version: "0.1.0",
        kernelAbi: "^1.0.0",
        extraBody: "v1-mutated",
      });
      const legacyCar = await buildTempAppCarBytes({
        includeSystemApp: false,
        extraBody: "legacy",
      });

      const relV1 = {
        tag: "system-console@0.1.0",
        assetName: "app.system-console.car",
        url: `${OFFICIAL_RELEASE_DOWNLOAD_PREFIX}system-console@0.1.0/app.system-console.car`,
        carBytes: carV1,
        draft: false,
        prerelease: false,
      };
      const relV2 = {
        tag: "system-console@0.2.0",
        assetName: "app.system-console.car",
        url: `${OFFICIAL_RELEASE_DOWNLOAD_PREFIX}system-console@0.2.0/app.system-console.car`,
        carBytes: carV2,
        draft: false,
        prerelease: false,
      };
      const relLegacy = {
        tag: "system-console@0.0.1",
        assetName: "app.system-console.car",
        url: `${OFFICIAL_RELEASE_DOWNLOAD_PREFIX}system-console@0.0.1/app.system-console.car`,
        carBytes: legacyCar,
        draft: false,
        prerelease: false,
      };
      const relPre = {
        tag: "system-console@0.3.0-rc.1",
        assetName: "app.system-console.car",
        url: `${OFFICIAL_RELEASE_DOWNLOAD_PREFIX}system-console@0.3.0-rc.1/app.system-console.car`,
        carBytes: carV2,
        draft: false,
        prerelease: true,
      };

      const initial = await projectReleaseManifest({
        releases: [relV1, relLegacy, relPre],
      });
      expect(
        initial.manifest.apps["system-console"]?.map((e) => e.version),
      ).toEqual(["0.1.0"]);
      expect(initial.excluded).toEqual([
        expect.objectContaining({
          tag: "system-console@0.0.1",
          reason: "missing_system_app_manifest",
        }),
        expect.objectContaining({
          tag: "system-console@0.3.0-rc.1",
          reason: "prerelease",
        }),
      ]);

      // Adding v0.2.0 while retaining v0.1.0 succeeds and sorts descending
      const updated = await projectReleaseManifest({
        releases: [relV1, relV2],
        previousManifest: initial.manifest,
      });
      expect(
        updated.manifest.apps["system-console"]?.map((e) => e.version),
      ).toEqual(["0.2.0", "0.1.0"]);

      // Dropping v0.1.0 fails closed with regression error
      await expect(
        projectReleaseManifest({
          releases: [relV2],
          previousManifest: updated.manifest,
        }),
      ).rejects.toThrow(/regression/i);

      // Mutating v0.1.0 CAR fails closed with immutability conflict
      await expect(
        projectReleaseManifest({
          releases: [{ ...relV1, carBytes: carV1Mutated }, relV2],
          previousManifest: updated.manifest,
        }),
      ).rejects.toThrow(/immutable/i);
    });

    it("rejects /releases/latest/download/ URLs, duplicate JSON keys, and readback drift", () => {
      expect(compareSemver("1.2.0", "1.10.0")).toBeLessThan(0);
      expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);

      expect(() =>
        parseReleaseManifestJson(
          JSON.stringify({
            format: 1,
            apps: {
              "system-console": [
                {
                  version: "0.1.0",
                  kernelAbi: "^1.0.0",
                  bindings: [],
                  cid: "bafyreieosvcalrhqa3brr3zmxuoryztfmqez2y5ugb37kgrsamvq6n6v5u",
                  sha256: "a".repeat(64),
                  url: "https://github.com/silvermoon-work/ipab-apps/releases/download/latest/app.system-console.car",
                },
              ],
            },
          }),
        ),
      ).toThrow(/fixed tag/i);

      expect(() =>
        parseReleaseManifestJson('{"format":1,"format":1,"apps":{}}'),
      ).toThrow(/duplicate/i);

      expect(() =>
        verifyReleaseManifestReadback({
          expectedJson: JSON.stringify({ format: 1, apps: {} }),
          readbackJson: JSON.stringify({
            format: 1,
            apps: { "system-console": [] },
          }),
        }),
      ).toThrow(/readback mismatch/i);
    });
  },
);
