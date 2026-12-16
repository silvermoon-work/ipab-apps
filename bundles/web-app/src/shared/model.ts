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

export const webAppAssetSchema = z
  .object({
    path: z.string().min(1).max(1024),
    mimeType: z.string().min(1),
    encoding: z.enum(["utf8", "base64"]),
    content: z.string(),
    sizeBytes: z.number().int().nonnegative(),
  })
  .strict();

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
