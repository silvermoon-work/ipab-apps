import { z } from "zod";
import { chunkedContentMetaSchema } from "./chunking.js";

export const wikiHeadingSchema = z.object({
  depth: z.number().int().min(1).max(6),
  text: z.string(),
  slug: z.string(),
});
export type WikiHeading = z.infer<typeof wikiHeadingSchema>;

export const wikiFrontmatterSchema = z.record(z.string(), z.unknown());
export type WikiFrontmatter = z.infer<typeof wikiFrontmatterSchema>;

export const wikiNavItemSchema = z.object({
  path: z.string().min(1),
  title: z.string().min(1),
});
export type WikiNavItem = z.infer<typeof wikiNavItemSchema>;

export const wikiNavGroupSchema = z.object({
  group: z.string().min(1),
  items: z.array(wikiNavItemSchema),
});
export type WikiNavGroup = z.infer<typeof wikiNavGroupSchema>;

export const wikiPageMetaSchema = z.object({
  path: z.string().min(1),
  title: z.string().min(1),
  summary: z.string(),
  group: z.string().nullable(),
  tags: z.array(z.string()),
  headings: z.array(wikiHeadingSchema),
  outgoingLinks: z.array(z.string()),
  backlinks: z.array(z.string()),
  prevPath: z.string().nullable(),
  nextPath: z.string().nullable(),
  frontmatter: wikiFrontmatterSchema,
  wordCount: z.number().int().min(0),
  lineCount: z.number().int().min(0),
});
export type WikiPageMeta = z.infer<typeof wikiPageMetaSchema>;

export const wikiPageContentSchema = z.object({
  path: z.string().min(1),
  title: z.string().min(1),
  rawContent: z.string(),
  bodyContent: z.string(),
  frontmatter: wikiFrontmatterSchema,
  headings: z.array(wikiHeadingSchema),
  backlinks: z.array(z.string()),
  prevPath: z.string().nullable(),
  nextPath: z.string().nullable(),
  group: z.string().nullable(),
  revision: z.number().int().min(0),
  chunked: z.boolean().optional(),
  contentMeta: chunkedContentMetaSchema.optional(),
});
export type WikiPageContent = z.infer<typeof wikiPageContentSchema>;

export const wikiSearchResultSchema = z.object({
  path: z.string().min(1),
  title: z.string().min(1),
  group: z.string().nullable(),
  snippet: z.string(),
  matchCount: z.number().int().min(1),
});
export type WikiSearchResult = z.infer<typeof wikiSearchResultSchema>;

export const wikiNavigationRequestSchema = z.object({
  path: z.string().min(1),
  anchor: z.string().min(1).optional(),
  revision: z.number().int().min(0).optional(),
  seq: z.number().int().min(1),
});
export type WikiNavigationRequest = z.infer<typeof wikiNavigationRequestSchema>;

export const wikiModeSchema = z.enum(["single", "wiki"]);
export type WikiMode = z.infer<typeof wikiModeSchema>;

export const wikiModelSchema = z.object({
  snapshotKey: z.string().min(1).optional(),
  mode: wikiModeSchema,
  title: z.string().min(1),
  description: z.string(),
  home: z.string().min(1),
  entryPath: z.string().min(1),
  rootCid: z.string().nullable(),
  revision: z.number().int().min(0),
  nav: z.array(wikiNavGroupSchema),
  pages: z.record(z.string(), wikiPageMetaSchema),
  orderedPaths: z.array(z.string().min(1)),
  readOnly: z.boolean(),
  dirty: z.boolean(),
  /**
   * Inline initial page content is included only when the entire session_state
   * payload fits safely within the <=65,536-byte MCP JSON-RPC frame budget.
   * Otherwise the UI fetches the page body via read_page / read_page_chunk.
   */
  initialPage: wikiPageContentSchema.optional(),
  navigationRequest: wikiNavigationRequestSchema.optional(),
});
export type WikiModel = z.infer<typeof wikiModelSchema>;

export function isWikiModel(value: unknown): value is WikiModel {
  return wikiModelSchema.safeParse(value).success;
}

export const wikiViewStateSchema = z.object({
  activePage: z.string().min(1),
  activeAnchor: z.string().min(1).optional(),
  revision: z.number().int().min(0).optional(),
});
export type WikiViewState = z.infer<typeof wikiViewStateSchema>;

export const WIKI_UI_RESOURCE_URI = "ui://ipab-wiki-viewer/viewer" as const;

export const wikiPageSummarySchema = z.object({
  path: z.string().min(1),
  title: z.string().min(1),
  group: z.string().nullable(),
  headingCount: z.number().int().min(0),
  backlinkCount: z.number().int().min(0),
});
export type WikiPageSummary = z.infer<typeof wikiPageSummarySchema>;

export const WIKI_MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const WIKI_INLINE_PAGE_LIMIT_BYTES = 16 * 1024;

export interface WikiManifest {
  title: string;
  description: string;
  home: string;
  nav: Array<{
    group: string;
    items: Array<{ path: string; title?: string }>;
  }>;
}
