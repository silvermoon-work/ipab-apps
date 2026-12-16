import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareApp } from "@ipab/cli/devtools";
import webAppType from "../content/.bundle-type.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
await prepareApp(root, { replace: true, supportedTypes: [webAppType] });
const work = await mkdtemp(join(root, ".ipab-web-app-build-"));
try {
  const cli = join(
    dirname(fileURLToPath(import.meta.resolve("@ipab/cli/package.json"))),
    "dist",
    "main.js",
  );
  for (const [command, input, output] of [
    ["assemble", join(root, "dist", "prepared-app"), "app.car"],
    ["build", join(root, "content"), "demo.car"],
  ]) {
    const result = spawnSync(
      process.execPath,
      [
        cli,
        "--state-dir",
        join(work, "state"),
        "bundle",
        command,
        input,
        "--output",
        join(root, "dist", output),
        "--no-import",
        "--replace",
      ],
      { stdio: "inherit", shell: false },
    );
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(`Bundle build failed (${result.status})`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
