import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseSystemAppManifestJson,
  SYSTEM_APP_MANIFEST_PATH,
  validateSystemAppManifest,
} from "../../../scripts/lib/system-app-manifest.mjs";

const fixturesDir = fileURLToPath(
  new URL("../../../fixtures/system-app", import.meta.url),
);

async function readFixtureText(name: string): Promise<string> {
  return readFile(`${fixturesDir}/${name}`, "utf8");
}

async function readBuiltSystemAppJson(relativePath: string): Promise<string> {
  const fullPath = fileURLToPath(new URL(relativePath, import.meta.url));
  return readFile(fullPath, "utf8");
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

  it("embeds valid resources/system-app.json in wiki-viewer, template-viewer, and webapp-viewer builds", async () => {
    const wikiMeta = parseSystemAppManifestJson(
      await readBuiltSystemAppJson(
        `../dist/prepared-app/${SYSTEM_APP_MANIFEST_PATH}`,
      ),
    );
    expect(wikiMeta.name).toBe("wiki-viewer");
    expect(wikiMeta.bindings.length).toBe(2);

    const templateMeta = parseSystemAppManifestJson(
      await readBuiltSystemAppJson(
        `../../template-viewer/dist/prepared-app/${SYSTEM_APP_MANIFEST_PATH}`,
      ),
    );
    expect(templateMeta.name).toBe("template-viewer");
    expect(templateMeta.bindings.length).toBe(1);

    const webappMeta = parseSystemAppManifestJson(
      await readBuiltSystemAppJson(
        `../../webapp-viewer/dist/prepared-app/${SYSTEM_APP_MANIFEST_PATH}`,
      ),
    );
    expect(webappMeta.name).toBe("webapp-viewer");
    expect(webappMeta.bindings.length).toBe(1);
  });
});
