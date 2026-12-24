import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleType } from "@ipab/bundle";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import markdownSchema from "../../schemas/markdown.json" with { type: "json" };
import wikiSchema from "../../schemas/wiki.json" with { type: "json" };
import {
  WIKI_UI_RESOURCE_URI,
  wikiModelSchema,
  wikiViewStateSchema,
  type WikiModel,
  type WikiPageSummary,
  type WikiViewState,
} from "../shared/model.js";
import {
  normalizeBundlePath,
  resolveWikiLink,
  searchWikiPages,
} from "../shared/wiki-index.js";
import {
  createEditableViewerKernelApp,
  createEditableViewerMcpServer,
  createEditableViewerSession,
  defineEditableViewer,
  RevisionConflictError,
  type EditableCodec,
  type EditableViewerDefinition,
  type EditableViewerSession,
  type EditableViewerStorage,
} from "./editable-runtime.js";
import {
  buildPageContent,
  getLoadedWiki,
  loadWikiBundle,
  readPageChunk,
  saveWikiBundle,
  updateLoadedWikiPage,
} from "./load.js";

export {
  createEditableViewerKernelApp,
  createEditableViewerMcpServer,
  createEditableViewerSession,
  RevisionConflictError,
};
export type { EditableViewerSession, EditableViewerStorage };

export const VIEWER_RESOURCE_URI = WIKI_UI_RESOURCE_URI;
export const MCP_VIEWER_ASSET_PATH = "resources/mcp/viewer.html" as const;
export const VIEW_ASSET_DIR = "resources/mcp" as const;

export const wikiBundleType: BundleType = wikiSchema;
export const markdownBundleType: BundleType = markdownSchema;
export const supportedBundleTypes: readonly BundleType[] = [
  wikiBundleType,
  markdownBundleType,
];

export type UiAssetReader = (path: string) => Promise<Uint8Array | string>;

interface UiChunkManifest {
  readonly chunked: boolean;
  readonly count: number;
  readonly totalBytes: number;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function readAssetText(
  readAsset: UiAssetReader,
  path: string,
): Promise<string> {
  const value = await readAsset(path);
  return typeof value === "string" ? value : utf8Decoder.decode(value);
}

export function createFsUiAssetReader(baseUrl: string): UiAssetReader {
  const baseDir = dirname(fileURLToPath(baseUrl));
  return async (assetPath: string) => {
    const fullPath = resolve(baseDir, assetPath);
    return await readFile(fullPath);
  };
}

function jsonToolResult(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function buildPageSummaries(model: Readonly<WikiModel>): WikiPageSummary[] {
  return model.orderedPaths
    .map((p) => model.pages[p])
    .filter((meta): meta is NonNullable<typeof meta> => meta !== undefined)
    .map((meta) => ({
      path: meta.path,
      title: meta.title,
      group: meta.group,
      headingCount: meta.headings.length,
      backlinkCount: meta.backlinks.length,
    }));
}

export interface CreateWikiViewerOptions {
  readonly readAsset?: UiAssetReader;
}

export function createWikiViewerDefinition(
  options: CreateWikiViewerOptions = {},
): EditableViewerDefinition<WikiModel> {
  const readAsset = options.readAsset ?? createFsUiAssetReader(import.meta.url);

  const wikiCodec: EditableCodec<WikiModel> = {
    type: wikiBundleType,
    load: (bundle, loadOpts) => loadWikiBundle(bundle, loadOpts),
    save: (model, saveCtx) => saveWikiBundle(model, saveCtx),
  };

  const markdownCodec: EditableCodec<WikiModel> = {
    type: markdownBundleType,
    load: (bundle, loadOpts) => loadWikiBundle(bundle, loadOpts),
    save: (model, saveCtx) => saveWikiBundle(model, saveCtx),
  };

  const emptyInput = z.object({}).strict();
  const readPageInput = z
    .object({ path: z.string().min(1).max(512).optional() })
    .strict();
  const readPageChunkInput = z
    .object({
      path: z.string().min(1).max(512),
      part: z.number().int().nonnegative(),
    })
    .strict();
  const searchWikiInput = z
    .object({
      query: z.string().max(256),
      limit: z.number().int().min(1).max(100).optional(),
    })
    .strict();
  const navigatePageInput = z
    .object({
      fromPath: z.string().min(1).max(512).optional(),
      href: z.string().min(1).max(1024),
    })
    .strict();
  const readUiAssetChunkInput = z
    .object({ part: z.number().int().nonnegative() })
    .strict();
  const updatePageInput = z
    .object({
      path: z.string().min(1).max(512),
      content: z.string(),
      expectedRevision: z.number().int().nonnegative().optional(),
    })
    .strict();

  return defineEditableViewer({
    name: "wiki-viewer",
    version: "1.0.0",
    model: wikiModelSchema,
    codecs: [wikiCodec, markdownCodec],
    views: [
      {
        name: "wiki",
        resourceUri: VIEWER_RESOURCE_URI,
        entry: MCP_VIEWER_ASSET_PATH,
        assetRoot: VIEW_ASSET_DIR,
        description:
          "Interactive unified Markdown & multi-page Wiki viewer and editor.",
      },
    ],
    viewState: {
      schema: wikiViewStateSchema,
      initial: (model): WikiViewState => ({
        activePage: model.home,
        revision: model.revision,
      }),
      description: "Active page path and optional heading anchor.",
    },
    queries: {
      show_wiki: {
        description:
          "Return overview metadata, mode (single or wiki), navigation tree, and active page info.",
        input: emptyInput,
        viewUri: VIEWER_RESOURCE_URI,
        execute: (model, _input, context) =>
          jsonToolResult({
            mode: model.mode,
            title: model.title,
            description: model.description,
            home: model.home,
            entryPath: model.entryPath,
            nav: model.nav,
            orderedPaths: model.orderedPaths,
            pageCount: model.orderedPaths.length,
            revision: context.revision,
            dirty: model.dirty,
            readOnly: model.readOnly,
          }),
      },
      list_pages: {
        description:
          "List all pages in reading order with titles, groups, heading counts, and backlink counts.",
        input: emptyInput,
        execute: (model) =>
          jsonToolResult({
            mode: model.mode,
            pages: buildPageSummaries(model),
            total: model.orderedPaths.length,
          }),
      },
      read_page: {
        description:
          "Read a Markdown page by bundle-relative path (defaults to the home/entry page). Large pages return chunked metadata for read_page_chunk.",
        input: readPageInput,
        execute: (model, input, context) => {
          const loaded = getLoadedWiki(model);
          const targetPath = input.path
            ? normalizeBundlePath(input.path)
            : model.home;
          return jsonToolResult(
            buildPageContent(loaded, targetPath, context.revision),
          );
        },
      },
      read_page_chunk: {
        description:
          "Read one base64 UTF-8 chunk of a large Markdown page whose read_page response returned chunked=true.",
        input: readPageChunkInput,
        execute: (model, input) => {
          const loaded = getLoadedWiki(model);
          return jsonToolResult(readPageChunk(loaded, input.path, input.part));
        },
      },
      search_wiki: {
        description:
          "Search across all pages in the Wiki or Markdown document by keyword.",
        input: searchWikiInput,
        execute: (model, input) => {
          const loaded = getLoadedWiki(model);
          const hits = searchWikiPages(
            loaded.index,
            loaded.files,
            input.query,
            input.limit ?? 20,
          );
          return jsonToolResult({
            query: input.query,
            hits,
            total: hits.length,
          });
        },
      },
      navigate_page: {
        description:
          "Resolve a relative Markdown or Wiki link from one page to another and return the target page content.",
        input: navigatePageInput,
        execute: (model, input, context) => {
          const loaded = getLoadedWiki(model);
          const from = input.fromPath
            ? normalizeBundlePath(input.fromPath)
            : model.home;
          const knownPaths = new Set(loaded.files.keys());
          const resolved = resolveWikiLink(from, input.href, knownPaths);
          if (!resolved) {
            throw new Error(
              `Link target "${input.href}" from "${from}" does not resolve to any page in this bundle.`,
            );
          }
          const page = buildPageContent(
            loaded,
            resolved.path,
            context.revision,
          );
          return jsonToolResult({
            fromPath: from,
            href: input.href,
            resolvedPath: resolved.path,
            ...(resolved.anchor ? { fragment: resolved.anchor } : {}),
            page,
          });
        },
      },
      ui_asset_chunk: {
        description:
          "Read a chunked UI asset part for the embedded MCP Apps viewer shell.",
        input: readUiAssetChunkInput,
        execute: async (_model, input) => {
          const manifestRaw = await readAssetText(
            readAsset,
            `${VIEW_ASSET_DIR}/ui-manifest.json`,
          );
          const manifest = JSON.parse(manifestRaw) as UiChunkManifest;
          if (
            !manifest.chunked ||
            input.part < 0 ||
            input.part >= manifest.count
          ) {
            throw new Error(
              `UI asset chunk ${String(input.part)} out of range (count=${String(manifest.count)}).`,
            );
          }
          const chunk = await readAssetText(
            readAsset,
            `${VIEW_ASSET_DIR}/ui-chunk-${String(input.part)}.b64`,
          );
          return {
            content: [],
            structuredContent: {
              part: input.part,
              count: manifest.count,
              totalBytes: manifest.totalBytes,
              dataBase64: chunk.trim(),
            },
          };
        },
      },
    },
    operators: {
      update_page: {
        description:
          "Update the Markdown content of an existing page in memory. Pass expectedRevision for optimistic concurrency control.",
        input: updatePageInput,
        apply: (previous, input) => {
          const nextModel = updateLoadedWikiPage(
            previous,
            input.path,
            input.content,
          );
          const nextLoaded = getLoadedWiki(nextModel);
          const normalized = normalizeBundlePath(input.path);
          const page = buildPageContent(
            nextLoaded,
            normalized,
            nextModel.revision,
          );
          return {
            model: nextModel,
            result: jsonToolResult({
              path: normalized,
              revision: nextModel.revision,
              dirty: true,
              page,
            }),
          };
        },
      },
    },
  });
}

export const wikiViewerDefinition = createWikiViewerDefinition();
