import { createHash } from "node:crypto";
import {
  assertNoDuplicateJsonKeys,
  isValidCidString,
  validateSystemAppManifest,
} from "./system-app-manifest.mjs";
import {
  MISSING_SYSTEM_APP_MANIFEST_CODE,
  verifyReleaseCar,
} from "./verify-release-car.mjs";

export const RELEASE_MANIFEST_FORMAT = 1;
export const RELEASE_MANIFEST_FILENAME = "release-manifest.json";
export const RELEASE_MANIFEST_INDEX_TAG = "system-apps-index";
export const RELEASE_MANIFEST_MAX_BYTES = 512 * 1024;
export const OFFICIAL_RELEASE_DOWNLOAD_PREFIX =
  "https://github.com/silvermoon-work/ipab-apps/releases/download/";

const SHA256_RE = /^[0-9a-f]{64}$/;
const APP_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_EXACT_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const ALLOWED_ROOT_KEYS = new Set(["format", "apps"]);
const ALLOWED_ENTRY_KEYS = new Set([
  "version",
  "kernelAbi",
  "minKernelVersion",
  "l1ApiVersion",
  "bindings",
  "cid",
  "sha256",
  "url",
]);

function parseSemverParts(version) {
  const m = SEMVER_EXACT_RE.exec(version);
  if (!m) {
    throw new Error(`Invalid SemVer: "${String(version)}"`);
  }
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

/**
 * Deterministic SemVer 2.0.0 ordering (returns <0 if a < b, 0 if equal, >0 if a > b).
 */
export function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;
    const aNum = /^[0-9]+$/.test(ai);
    const bNum = /^[0-9]+$/.test(bi);
    if (aNum && bNum) return Number(ai) - Number(bi);
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return aPre.length - bPre.length;
}

function validateFixedReleaseUrl(url) {
  if (
    typeof url !== "string" ||
    !url.startsWith(OFFICIAL_RELEASE_DOWNLOAD_PREFIX)
  ) {
    throw new Error(
      `release-manifest entry url must start with ${OFFICIAL_RELEASE_DOWNLOAD_PREFIX}`,
    );
  }
  const rest = url.slice(OFFICIAL_RELEASE_DOWNLOAD_PREFIX.length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0 || rest.indexOf("/", slashIdx + 1) !== -1) {
    throw new Error(
      `release-manifest entry url must have /<tag>/<asset> path: "${url}"`,
    );
  }
  const tag = rest.slice(0, slashIdx);
  const asset = rest.slice(slashIdx + 1);
  if (tag === "latest" || tag.includes("..")) {
    throw new Error(
      `release-manifest entry url must use a fixed tag, not "${tag}"`,
    );
  }
  if (!/^app\.[a-z0-9][a-z0-9-]*\.car$/.test(asset)) {
    throw new Error(
      `release-manifest entry url asset must match app.<name>.car: "${asset}"`,
    );
  }
  return { tag, asset };
}

function validateReleaseEntry(appName, entry) {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw new Error(
      `release-manifest apps["${appName}"] entry must be an object`,
    );
  }
  for (const key of Object.keys(entry)) {
    if (!ALLOWED_ENTRY_KEYS.has(key)) {
      throw new Error(
        `release-manifest apps["${appName}"] entry has unknown field "${key}"`,
      );
    }
  }
  if (typeof entry.cid !== "string" || !isValidCidString(entry.cid)) {
    throw new Error(
      `release-manifest apps["${appName}"] entry.cid is not a valid CID: "${String(entry.cid)}"`,
    );
  }
  if (typeof entry.sha256 !== "string" || !SHA256_RE.test(entry.sha256)) {
    throw new Error(
      `release-manifest apps["${appName}"] entry.sha256 must be 64 lowercase hex chars`,
    );
  }
  validateFixedReleaseUrl(entry.url);

  // Reuse system-app.v1 validation for version, kernelAbi, minKernelVersion, l1ApiVersion, bindings.
  const validatedMeta = validateSystemAppManifest({
    format: 1,
    name: appName,
    version: entry.version,
    kernelAbi: entry.kernelAbi,
    ...(entry.minKernelVersion !== undefined
      ? { minKernelVersion: entry.minKernelVersion }
      : {}),
    ...(entry.l1ApiVersion !== undefined
      ? { l1ApiVersion: entry.l1ApiVersion }
      : {}),
    bindings: entry.bindings,
  });

  const normalized = {
    version: validatedMeta.version,
    kernelAbi: validatedMeta.kernelAbi,
    ...(validatedMeta.minKernelVersion !== undefined
      ? { minKernelVersion: validatedMeta.minKernelVersion }
      : {}),
    ...(validatedMeta.l1ApiVersion !== undefined
      ? { l1ApiVersion: validatedMeta.l1ApiVersion }
      : {}),
    bindings: validatedMeta.bindings,
    cid: entry.cid,
    sha256: entry.sha256,
    url: entry.url,
  };
  return normalized;
}

export function validateReleaseManifest(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("release-manifest.json must be a JSON object");
  }
  for (const key of Object.keys(value)) {
    if (!ALLOWED_ROOT_KEYS.has(key)) {
      throw new Error(`release-manifest.json has unknown root field "${key}"`);
    }
  }
  if (value.format !== RELEASE_MANIFEST_FORMAT) {
    throw new Error(
      `release-manifest.json format must be ${String(RELEASE_MANIFEST_FORMAT)}`,
    );
  }
  if (
    typeof value.apps !== "object" ||
    value.apps === null ||
    Array.isArray(value.apps)
  ) {
    throw new Error("release-manifest.json apps must be an object");
  }

  const apps = {};
  const sortedNames = Object.keys(value.apps).sort();
  for (const appName of sortedNames) {
    if (!APP_NAME_RE.test(appName)) {
      throw new Error(`release-manifest.json invalid app name "${appName}"`);
    }
    const rawEntries = value.apps[appName];
    if (!Array.isArray(rawEntries)) {
      throw new Error(
        `release-manifest.json apps["${appName}"] must be an array`,
      );
    }
    const seenVersions = new Set();
    const entries = [];
    for (const rawEntry of rawEntries) {
      const normalized = validateReleaseEntry(appName, rawEntry);
      if (seenVersions.has(normalized.version)) {
        throw new Error(
          `release-manifest.json duplicate version "${normalized.version}" for app "${appName}"`,
        );
      }
      seenVersions.add(normalized.version);
      entries.push(normalized);
    }
    entries.sort((a, b) => compareSemver(b.version, a.version));
    apps[appName] = entries;
  }

  return {
    format: RELEASE_MANIFEST_FORMAT,
    apps,
  };
}

export function parseReleaseManifestJson(raw) {
  const bytes =
    typeof raw === "string" ? Buffer.from(raw, "utf8") : Buffer.from(raw);
  if (bytes.byteLength > RELEASE_MANIFEST_MAX_BYTES) {
    throw new Error(
      `release-manifest.json exceeds maximum size of ${String(RELEASE_MANIFEST_MAX_BYTES)} bytes`,
    );
  }
  const text = bytes.toString("utf8");
  assertNoDuplicateJsonKeys(text);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `release-manifest.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  return validateReleaseManifest(parsed);
}

function entriesEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Deterministically project a multi-version release-manifest.json from retained
 * formal release CAR artifacts.
 *
 * - Legacy CARs lacking resources/system-app.json are recorded in `excluded`
 *   (never guessed into compatibility entries).
 * - Malformed CARs or malformed resources/system-app.json fail closed.
 * - Duplicate (name, version) entries with conflicting content fail closed.
 * - When `previousManifest` is provided, every previously published (name, version)
 *   must still be present and bit-for-bit identical (no silent disappearance or mutation).
 */
export async function projectReleaseManifest({ releases, previousManifest }) {
  const byApp = new Map();
  const excluded = [];

  for (const item of releases) {
    if (item.draft || item.prerelease) {
      excluded.push({
        tag: item.tag,
        assetName: item.assetName,
        url: item.url,
        reason: item.draft ? "draft_release" : "prerelease",
      });
      continue;
    }

    validateFixedReleaseUrl(item.url);

    let verified;
    try {
      verified = await verifyReleaseCar({
        carPath: item.carPath,
        carBytes: item.carBytes,
      });
    } catch (err) {
      if (
        err instanceof Error &&
        "code" in err &&
        err.code === MISSING_SYSTEM_APP_MANIFEST_CODE
      ) {
        excluded.push({
          tag: item.tag,
          assetName: item.assetName,
          url: item.url,
          reason: "missing_system_app_manifest",
        });
        continue;
      }
      throw err;
    }

    const { systemApp, cid, sha256 } = verified;
    const entry = {
      version: systemApp.version,
      kernelAbi: systemApp.kernelAbi,
      ...(systemApp.minKernelVersion !== undefined
        ? { minKernelVersion: systemApp.minKernelVersion }
        : {}),
      ...(systemApp.l1ApiVersion !== undefined
        ? { l1ApiVersion: systemApp.l1ApiVersion }
        : {}),
      bindings: systemApp.bindings,
      cid,
      sha256,
      url: item.url,
    };

    let appMap = byApp.get(systemApp.name);
    if (!appMap) {
      appMap = new Map();
      byApp.set(systemApp.name, appMap);
    }
    const existing = appMap.get(entry.version);
    if (existing) {
      if (!entriesEqual(existing, entry)) {
        const conflict = new Error(
          `Immutable release conflict for ${systemApp.name}@${entry.version}: conflicting CAR metadata`,
        );
        conflict.code = "IMMUTABLE_VERSION_CONFLICT";
        throw conflict;
      }
      continue;
    }
    appMap.set(entry.version, entry);
  }

  if (previousManifest !== undefined && previousManifest !== null) {
    const validatedPrev = validateReleaseManifest(previousManifest);
    for (const [appName, prevEntries] of Object.entries(validatedPrev.apps)) {
      const nextAppMap = byApp.get(appName);
      for (const prevEntry of prevEntries) {
        const nextEntry = nextAppMap?.get(prevEntry.version);
        if (!nextEntry) {
          const regression = new Error(
            `Release manifest regression: previously published ${appName}@${prevEntry.version} is missing from rebuild`,
          );
          regression.code = "REGRESSION_MISSING_ENTRY";
          throw regression;
        }
        if (!entriesEqual(prevEntry, nextEntry)) {
          const conflict = new Error(
            `Immutable release conflict for ${appName}@${prevEntry.version}: entry changed compared to previous manifest`,
          );
          conflict.code = "IMMUTABLE_VERSION_CONFLICT";
          throw conflict;
        }
      }
    }
  }

  const apps = {};
  for (const appName of [...byApp.keys()].sort()) {
    const entries = [...byApp.get(appName).values()].sort((a, b) =>
      compareSemver(b.version, a.version),
    );
    apps[appName] = entries;
  }

  const manifest = validateReleaseManifest({
    format: RELEASE_MANIFEST_FORMAT,
    apps,
  });
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  const sha256 = createHash("sha256").update(json, "utf8").digest("hex");

  return {
    manifest,
    json,
    sha256,
    excluded,
  };
}

/**
 * Verify that an uploaded release-manifest.json readback matches the projected manifest.
 */
export function verifyReleaseManifestReadback({ expectedJson, readbackJson }) {
  const expected = parseReleaseManifestJson(expectedJson);
  const actual = parseReleaseManifestJson(readbackJson);
  const expectedCanonical = `${JSON.stringify(expected, null, 2)}\n`;
  const actualCanonical = `${JSON.stringify(actual, null, 2)}\n`;
  const expectedSha256 = createHash("sha256")
    .update(expectedCanonical, "utf8")
    .digest("hex");
  const actualSha256 = createHash("sha256")
    .update(actualCanonical, "utf8")
    .digest("hex");
  if (
    expectedSha256 !== actualSha256 ||
    expectedCanonical !== actualCanonical
  ) {
    throw new Error(
      `release-manifest.json readback mismatch: expected sha256 ${expectedSha256}, got ${actualSha256}`,
    );
  }
  return {
    sha256: actualSha256,
    manifest: actual,
  };
}
