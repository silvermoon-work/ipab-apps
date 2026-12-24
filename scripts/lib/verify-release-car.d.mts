import type { SystemAppManifest } from "./system-app-manifest.mjs";

export const MISSING_SYSTEM_APP_MANIFEST_CODE: "MISSING_SYSTEM_APP_MANIFEST";

export interface VerifyReleaseCarOptions {
  readonly carPath?: string;
  readonly carBytes?: Uint8Array;
  readonly expectedCid?: string;
  readonly expectedName?: string;
  readonly expectedVersion?: string;
  readonly expectedEntry?: string;
}

export interface VerifiedReleaseCar {
  readonly cid: string;
  readonly sha256: string;
  readonly entry: string;
  readonly systemApp: SystemAppManifest;
}

export function verifyReleaseCar(
  options: VerifyReleaseCarOptions,
): Promise<VerifiedReleaseCar>;
