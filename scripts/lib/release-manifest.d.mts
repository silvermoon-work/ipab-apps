import type { SystemAppBinding } from "./system-app-manifest.mjs";

export const RELEASE_MANIFEST_FORMAT: 1;
export const RELEASE_MANIFEST_FILENAME: "release-manifest.json";
export const RELEASE_MANIFEST_INDEX_TAG: "system-apps-index";
export const RELEASE_MANIFEST_MAX_BYTES: number;
export const OFFICIAL_RELEASE_DOWNLOAD_PREFIX: string;

export interface ReleaseManifestEntry {
  readonly version: string;
  readonly kernelAbi: string;
  readonly minKernelVersion?: string;
  readonly l1ApiVersion?: string;
  readonly bindings: readonly SystemAppBinding[];
  readonly cid: string;
  readonly sha256: string;
  readonly url: string;
}

export interface ReleaseManifest {
  readonly format: 1;
  readonly apps: Readonly<Record<string, readonly ReleaseManifestEntry[]>>;
}

export interface ReleaseProjectionCandidate {
  readonly tag: string;
  readonly assetName: string;
  readonly url: string;
  readonly carPath?: string;
  readonly carBytes?: Uint8Array;
  readonly draft?: boolean;
  readonly prerelease?: boolean;
}

export interface ExcludedReleaseAsset {
  readonly tag: string;
  readonly assetName: string;
  readonly url: string;
  readonly reason: string;
}

export interface ProjectedReleaseManifest {
  readonly manifest: ReleaseManifest;
  readonly json: string;
  readonly sha256: string;
  readonly excluded: readonly ExcludedReleaseAsset[];
}

export function compareSemver(a: string, b: string): number;
export function validateReleaseManifest(value: unknown): ReleaseManifest;
export function parseReleaseManifestJson(
  raw: string | Uint8Array,
): ReleaseManifest;
export function projectReleaseManifest(options: {
  readonly releases: readonly ReleaseProjectionCandidate[];
  readonly previousManifest?: ReleaseManifest | null;
}): Promise<ProjectedReleaseManifest>;
export function verifyReleaseManifestReadback(options: {
  readonly expectedJson: string;
  readonly readbackJson: string;
}): {
  readonly sha256: string;
  readonly manifest: ReleaseManifest;
};
