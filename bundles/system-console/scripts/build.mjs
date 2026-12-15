import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { prepareApp } = await import("@ipab/cli/devtools");
await prepareApp(fileURLToPath(new URL("../", import.meta.url)), {
  replace: true,
});
const work = await mkdtemp(join(process.cwd(), ".ipab-console-build-"));
try {
  const result = spawnSync(
    process.execPath,
    [
      join(
        dirname(fileURLToPath(import.meta.resolve("@ipab/cli/package.json"))),
        "dist",
        "main.js",
      ),
      "--state-dir",
      join(work, "state"),
      "bundle",
      "assemble",
      fileURLToPath(new URL("../dist/prepared-app/", import.meta.url)),
      "--output",
      fileURLToPath(new URL("../dist/app.car", import.meta.url)),
      "--no-import",
      "--replace",
    ],
    { stdio: "inherit", shell: false },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(work, { recursive: true, force: true });
}
