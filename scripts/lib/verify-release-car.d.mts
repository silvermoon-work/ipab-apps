import type { SystemAppManifest } from "./system-app-manifest.mjs";

export interface VerifyReleaseCarOptions {
  readonly carPath: string;
  readonly expectedCid?: string;
  readonly expectedName?: string;
  readonly expectedVersion?: string;
  readonly expectedEntry?: string;
}

export interface VerifiedReleaseCar {
  readonly cid: string;
  readonly entry: string;
  readonly systemApp: SystemAppManifest;
}

export function verifyReleaseCar(
  options: VerifyReleaseCarOptions,
): Promise<VerifiedReleaseCar>;
