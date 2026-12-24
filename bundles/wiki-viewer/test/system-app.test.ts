import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseSystemAppManifestJson,
  SYSTEM_APP_MANIFEST_PATH,
  validateSystemAppManifest,
} from "../../../scripts/lib/system-app-manifest.mjs";
import { verifyReleaseCar } from "../../../scripts/lib/verify-release-car.mjs";
import pkg from "../package.json" with { type: "json" };

const fixturesDir = fileURLToPath(
  new URL("../../../fixtures/system-app", import.meta.url),
);

async function readFixtureText(name: string): Promise<string> {
  return readFile(`${fixturesDir}/${name}`, "utf8");
}

describe("system-app.v1 manifest contract", { tags: ["unit"] }, () => {
  it("accepts all valid system-app fixtures", async () => {
    for (const name of [
      "valid-schema-binding.json",
      "valid-fallback-optional.json",
    ]) {
      const raw = await readFixtureText(name);
      const parsed = parseSystemAppManifestJson(raw);
      expect(() => validateSystemAppManifest(parsed)).not.toThrow();
    }
  });

  it("rejects all invalid system-app fixtures", async () => {
    for (const name of [
      "invalid-unknown-format.json",
      "invalid-unknown-field.json",
      "invalid-semver-version.json",
      "invalid-schema-cid.json",
      "invalid-empty-kernel-abi.json",
      "invalid-duplicate-keys.json",
    ]) {
      const raw = await readFixtureText(name);
      expect(
        () => parseSystemAppManifestJson(raw),
        `expected ${name} to fail validation`,
      ).toThrow();
    }
  });

  it("embeds valid resources/system-app.json in wiki-viewer dist and final app.car", async () => {
    const manifestPath = fileURLToPath(
      new URL(
        `../dist/prepared-app/${SYSTEM_APP_MANIFEST_PATH}`,
        import.meta.url,
      ),
    );
    const wikiMeta = parseSystemAppManifestJson(
      await readFile(manifestPath, "utf8"),
    );
    expect(wikiMeta.name).toBe("wiki-viewer");
    expect(wikiMeta.version).toBe(pkg.version);
    expect(wikiMeta.bindings.length).toBe(2);

    const carPath = fileURLToPath(new URL("../dist/app.car", import.meta.url));
    const verified = await verifyReleaseCar({
      carPath,
      expectedName: "wiki-viewer",
      expectedVersion: pkg.version,
    });
    expect(verified.cid).toMatch(/^bafy/);
    expect(verified.systemApp).toEqual(wikiMeta);

    await expect(
      verifyReleaseCar({ carPath, expectedName: "wrong-app" }),
    ).rejects.toThrow(/name mismatch/i);
    await expect(
      verifyReleaseCar({ carPath, expectedVersion: "9.9.9" }),
    ).rejects.toThrow(/version mismatch/i);
  });
});
