import { z } from "zod";

export const MAX_DESCRIPTOR_BYTES = 64 * 1024;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_TOTAL_BYTES = 640 * 1024;
export const MAX_FILES = 256;

export const MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
});

export function mimeTypeForPath(path: string): string | undefined {
  const slash = path.lastIndexOf("/");
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  return MIME_TYPES[name.slice(dot).toLowerCase()];
}

export const descriptorSchema = z
  .object({
    version: z.literal(1),
    title: z.string().trim().min(1).max(120),
    entry: z
      .string()
      .min(1)
      .max(1024)
      .regex(/\.html?$/i),
  })
  .strict();

export type WebAppDescriptor = z.infer<typeof descriptorSchema>;

export const STATIC_ASSET_URL_PATTERN =
  /^http:\/\/127\.0\.0\.1:\d+\/ui\/s\/[a-f0-9]{48}\/a\/[a-f0-9]{32}\/.+$/;

export const webAppAssetSchema = z
  .object({
    path: z.string().min(1).max(1024),
    mimeType: z.string().min(1),
    encoding: z.enum(["utf8", "base64", "url"]),
    content: z.string(),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (asset) =>
      asset.encoding !== "url" || STATIC_ASSET_URL_PATTERN.test(asset.content),
    "Static asset URL must be a valid loopback ipab.static assets endpoint.",
  );

export type WebAppAsset = z.infer<typeof webAppAssetSchema>;

export const webAppModelSchema = z
  .object({
    bundleCid: z.string().min(1),
    descriptor: descriptorSchema,
    assets: z.array(webAppAssetSchema),
    totalBytes: z.number().int().nonnegative(),
  })
  .strict();

export type WebAppModel = z.infer<typeof webAppModelSchema>;

export const webAppViewStateSchema = z
  .object({
    currentPage: z.string().min(1).max(1024),
  })
  .strict();

export type WebAppViewState = z.infer<typeof webAppViewStateSchema>;

export const webAppSelectionSchema = z
  .object({
    id: z.string().min(1).max(64),
    kind: z.enum(["element", "text"]),
    pagePath: z.string().min(1).max(1024),
    selector: z.string().min(1).max(512),
    tag: z.string().min(1).max(64),
    text: z.string().max(400),
    htmlExcerpt: z.string().max(1000),
    rect: z
      .object({
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().finite().nonnegative(),
        height: z.number().finite().nonnegative(),
      })
      .strict(),
  })
  .strict();

export type WebAppSelection = z.infer<typeof webAppSelectionSchema>;

function formatSelectionHeadline(
  selection: WebAppSelection,
  index: number,
): string {
  const snippet =
    selection.text.length > 28
      ? `${selection.text.slice(0, 25)}...`
      : selection.text;
  return snippet
    ? `#${String(index + 1)} ${selection.selector} "${snippet}"`
    : `#${String(index + 1)} ${selection.selector}`;
}

export function formatSelectionsModelContext(
  model: WebAppModel,
  selections: readonly WebAppSelection[],
): {
  readonly content: readonly {
    readonly type: "text";
    readonly text: string;
  }[];
} {
  return {
    content: selections.map((selection, index) => {
      const lines = [
        formatSelectionHeadline(selection, index),
        `App: ${model.descriptor.title} (${model.bundleCid})`,
        `Page: ${selection.pagePath}`,
        `Kind: ${selection.kind}`,
        `Bounds: ${String(Math.round(selection.rect.width))}x${String(Math.round(selection.rect.height))} at (${String(Math.round(selection.rect.x))}, ${String(Math.round(selection.rect.y))})`,
      ];
      if (selection.text.length > 0) {
        lines.push(`Text: ${selection.text}`);
      }
      if (selection.htmlExcerpt.length > 0) {
        lines.push("```html", selection.htmlExcerpt, "```");
      }
      return { type: "text" as const, text: lines.join("\n") };
    }),
  };
}
