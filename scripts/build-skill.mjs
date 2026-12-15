import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = join(
  dirname(fileURLToPath(import.meta.resolve("@ipab/cli/package.json"))),
  "dist",
  "main.js",
);
const outDir = join(root, "dist");
await mkdir(outDir, { recursive: true });
const outFile = join(outDir, "skill.ipab.car");
const work = await mkdtemp(join(root, ".ipab-skill-build-"));

try {
  const buildResult = spawnSync(
    process.execPath,
    [
      cli,
      "--state-dir",
      join(work, "state"),
      "bundle",
      "build",
      join(root, "skills", "ipab"),
      "--output",
      outFile,
      "--no-import",
      "--replace",
    ],
    { stdio: "inherit", shell: false },
  );
  if (buildResult.error) throw buildResult.error;
  if (buildResult.status !== 0) {
    process.exitCode = buildResult.status ?? 1;
    process.exit();
  }

  const inspectResult = spawnSync(
    process.execPath,
    [
      cli,
      "--state-dir",
      join(work, "state"),
      "bundle",
      "inspect",
      outFile,
      "--json",
    ],
    { encoding: "utf8", shell: false },
  );
  if (inspectResult.error) throw inspectResult.error;
  if (inspectResult.status !== 0) {
    process.stderr.write(inspectResult.stderr);
    process.exitCode = inspectResult.status ?? 1;
    process.exit();
  }
  const parsed = JSON.parse(inspectResult.stdout);
  if (parsed?.manifest?.entry !== "SKILL.md") {
    throw new Error(
      `Expected skill.ipab.car entry to be SKILL.md, got ${String(parsed?.manifest?.entry)}`,
    );
  }
  process.stdout.write(inspectResult.stdout);
} finally {
  await rm(work, { recursive: true, force: true });
}
