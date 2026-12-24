import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  OFFICIAL_RELEASE_DOWNLOAD_PREFIX,
  parseReleaseManifestJson,
  projectReleaseManifest,
  RELEASE_MANIFEST_FILENAME,
  RELEASE_MANIFEST_INDEX_TAG,
  verifyReleaseManifestReadback,
} from "./release-manifest.mjs";

const DEFAULT_REPO = "silvermoon-work/ipab-apps";
const CAR_ASSET_RE = /^app\.[a-z0-9][a-z0-9-]*\.car$/;

function runGh(args, options = {}) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

function listAllReleases(repo) {
  const raw = runGh([
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/releases?per_page=100`,
  ]);
  const pages = JSON.parse(raw);
  return pages.flat();
}

function downloadAsset({ repo, tag, assetName, destDir }) {
  runGh([
    "release",
    "download",
    tag,
    "--repo",
    repo,
    "--pattern",
    assetName,
    "--dir",
    destDir,
    "--clobber",
  ]);
  return join(destDir, assetName);
}

/**
 * Rebuild and publish the multi-version release-manifest.json on the dedicated
 * fixed index release (system-apps-index), enforcing non-regression,
 * same-(name, version) immutability, and post-upload readback verification.
 */
export async function rebuildAndPublishReleaseManifest({
  repo = DEFAULT_REPO,
  indexTag = RELEASE_MANIFEST_INDEX_TAG,
  dryRun = false,
  outputPath,
} = {}) {
  const workDir = mkdtempSync(join(tmpdir(), "ipab-release-manifest-"));
  try {
    const allReleases = listAllReleases(repo);
    const indexRelease = allReleases.find((r) => r.tag_name === indexTag);

    let previousManifest = null;
    if (
      indexRelease &&
      Array.isArray(indexRelease.assets) &&
      indexRelease.assets.some((a) => a.name === RELEASE_MANIFEST_FILENAME)
    ) {
      const prevDir = join(workDir, "prev");
      const prevPath = downloadAsset({
        repo,
        tag: indexTag,
        assetName: RELEASE_MANIFEST_FILENAME,
        destDir: prevDir,
      });
      previousManifest = parseReleaseManifestJson(
        readFileSync(prevPath, "utf8"),
      );
    }

    const candidates = [];
    for (const rel of allReleases) {
      const tag = rel.tag_name;
      if (tag === indexTag) continue;
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      for (const asset of assets) {
        if (!CAR_ASSET_RE.test(asset.name)) continue;
        const url = `${OFFICIAL_RELEASE_DOWNLOAD_PREFIX}${tag}/${asset.name}`;
        if (rel.draft || rel.prerelease) {
          candidates.push({
            tag,
            assetName: asset.name,
            url,
            draft: Boolean(rel.draft),
            prerelease: Boolean(rel.prerelease),
          });
          continue;
        }
        const dlDir = join(
          workDir,
          "cars",
          tag.replace(/[^A-Za-z0-9._-]/g, "_"),
        );
        const carPath = downloadAsset({
          repo,
          tag,
          assetName: asset.name,
          destDir: dlDir,
        });
        candidates.push({
          tag,
          assetName: asset.name,
          url,
          carPath,
          draft: false,
          prerelease: false,
        });
      }
    }

    const projected = await projectReleaseManifest({
      releases: candidates,
      previousManifest,
    });

    const outPath = outputPath ?? join(workDir, RELEASE_MANIFEST_FILENAME);
    writeFileSync(outPath, projected.json, "utf8");

    if (projected.excluded.length > 0) {
      process.stderr.write(
        `Excluded ${String(projected.excluded.length)} release asset(s) from ${RELEASE_MANIFEST_FILENAME}:\n`,
      );
      for (const item of projected.excluded) {
        process.stderr.write(
          `  - ${item.tag}/${item.assetName}: ${item.reason}\n`,
        );
      }
    }

    if (!dryRun) {
      if (!indexRelease) {
        runGh([
          "release",
          "create",
          indexTag,
          outPath,
          "--repo",
          repo,
          "--title",
          "IPAB Official System Apps Index",
          "--notes",
          "Dedicated index release hosting the multi-version release-manifest.json projected from verified official System App CAR releases.",
        ]);
      } else {
        runGh([
          "release",
          "upload",
          indexTag,
          outPath,
          "--repo",
          repo,
          "--clobber",
        ]);
      }

      const verifyDir = join(workDir, "readback");
      const readbackPath = downloadAsset({
        repo,
        tag: indexTag,
        assetName: RELEASE_MANIFEST_FILENAME,
        destDir: verifyDir,
      });
      const readbackJson = readFileSync(readbackPath, "utf8");
      verifyReleaseManifestReadback({
        expectedJson: projected.json,
        readbackJson,
      });
    }

    return projected;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dryRun = process.argv.includes("--dry-run");
  const repo = process.env.GITHUB_REPOSITORY || DEFAULT_REPO;
  const result = await rebuildAndPublishReleaseManifest({ repo, dryRun });
  process.stdout.write(
    `${JSON.stringify(
      {
        sha256: result.sha256,
        apps: Object.fromEntries(
          Object.entries(result.manifest.apps).map(([k, v]) => [k, v.length]),
        ),
        excludedCount: result.excluded.length,
        dryRun,
      },
      null,
      2,
    )}\n`,
  );
}
