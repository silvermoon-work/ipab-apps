export interface WriteMcpHtmlAssetOptions {
  readonly html: string;
  readonly assetDir: string;
  readonly entryFileName?: string;
  readonly title?: string;
  readonly chunkToolName?: string;
}

export interface WriteMcpHtmlAssetResult {
  readonly chunked: boolean;
  readonly count: number;
  readonly totalBytes: number;
  readonly entryPath: string;
}

export interface BuildEsmEntryOptions {
  readonly entryPoint: string;
  readonly outfile: string;
  readonly external?: readonly string[];
  readonly banner?: string;
}

export interface PackAppBundleCarOptions {
  readonly stagingDir: string;
  readonly outCarPath: string;
  readonly bundleMeta: Record<string, unknown>;
}

export function buildEsmEntry(options: BuildEsmEntryOptions): Promise<void>;
export function writeMcpHtmlAsset(
  options: WriteMcpHtmlAssetOptions,
): Promise<WriteMcpHtmlAssetResult>;
export function writeBundleCar(
  sourceDir: string,
  outCarPath: string,
): Promise<string>;
export function packAppBundleCar(
  options: PackAppBundleCarOptions,
): Promise<string>;
