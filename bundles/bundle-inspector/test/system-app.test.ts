import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { verifyReleaseCar } from "../../../scripts/lib/verify-release-car.mjs";

const bundleDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const pkg = JSON.parse(
  readFileSync(path.join(bundleDir, "package.json"), "utf8"),
) as { readonly version: string };

describe("bundle-inspector system-app CAR", { tags: ["release-e2e"] }, () => {
  it("packs dist/app.car with valid resources/system-app.json fallback binding", async () => {
    const carPath = path.join(bundleDir, "dist", "app.car");
    expect(existsSync(carPath)).toBe(true);
    const verified = await verifyReleaseCar({
      carPath,
      expectedName: "bundle-inspector",
      expectedVersion: pkg.version,
    });
    expect(verified.systemApp.name).toBe("bundle-inspector");
    expect(verified.systemApp.bindings).toEqual([{ kind: "fallback" }]);
  });
});
