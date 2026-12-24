import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseSystemAppManifestJson,
  SYSTEM_APP_MANIFEST_PATH,
} from "../../../scripts/lib/system-app-manifest.mjs";
import { verifyReleaseCar } from "../../../scripts/lib/verify-release-car.mjs";
import pkg from "../package.json" with { type: "json" };

describe("system-console system-app.v1 manifest", { tags: ["unit"] }, () => {
  it("embeds valid resources/system-app.json in dist and final app.car", async () => {
    const manifestPath = fileURLToPath(
      new URL(
        `../dist/prepared-app/${SYSTEM_APP_MANIFEST_PATH}`,
        import.meta.url,
      ),
    );
    const meta = parseSystemAppManifestJson(
      await readFile(manifestPath, "utf8"),
    );
    expect(meta.name).toBe("system-console");
    expect(meta.version).toBe(pkg.version);
    expect(meta.kernelAbi).toBe("^1.0.0");
    expect(meta.l1ApiVersion).toBeUndefined();
    expect(meta.bindings).toEqual([]);

    const carPath = fileURLToPath(new URL("../dist/app.car", import.meta.url));
    const verified = await verifyReleaseCar({
      carPath,
      expectedName: "system-console",
      expectedVersion: pkg.version,
    });
    expect(verified.cid).toMatch(/^bafy/);
    expect(verified.systemApp).toEqual(meta);
  });
});
