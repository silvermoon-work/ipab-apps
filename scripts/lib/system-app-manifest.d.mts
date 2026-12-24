export const SYSTEM_APP_MANIFEST_PATH: "resources/system-app.json";
export const SYSTEM_APP_MANIFEST_FORMAT: 1;
export const SYSTEM_APP_MANIFEST_MAX_BYTES: number;

export type SystemAppBinding =
  | { readonly kind: "fallback" }
  | { readonly kind: "schema"; readonly schemaCid: string };

export interface SystemAppManifest {
  readonly format: 1;
  readonly name: string;
  readonly version: string;
  readonly kernelAbi: string;
  readonly minKernelVersion?: string;
  readonly l1ApiVersion?: string;
  readonly bindings: readonly SystemAppBinding[];
}

export function validateSystemAppManifest(raw: unknown): SystemAppManifest;

export function parseSystemAppManifestJson(
  input: string | Uint8Array,
): SystemAppManifest;

export function writeSystemAppManifest(
  stageDir: string,
  manifest: SystemAppManifest,
): Promise<SystemAppManifest>;
