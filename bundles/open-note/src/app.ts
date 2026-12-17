import {
  parseBundlePreview,
  PREVIEW_MANIFEST_MAX_BYTES,
} from "@ipab/bundle/data";
import {
  defineViewer,
  createCardPreviewPatch,
  readViewerFile,
  type ViewerCodec,
  type ViewerFilePatch,
  type ViewerOperator,
  type ViewerQuery,
  type ViewerSaveContext,
} from "@ipab/viewer-sdk";
import { z } from "zod";
import v1 from "../schemas/note.json" with { type: "json" };
import v2 from "../schemas/note-v2.json" with { type: "json" };
import { parseMarkdownBlocks, type MarkdownBlock } from "./markdown-blocks.js";
import {
  NOTE_VIEWER_ASSET_PATH,
  NOTE_VIEWER_VIEW_URI,
  noteSchema,
  type NoteModel,
} from "./model.js";

export { supportedTypes } from "@ipab/viewer-sdk";
export {
  NOTE_VIEWER_ASSET_PATH,
  NOTE_VIEWER_VIEW_URI,
  noteSchema,
  type NoteModel,
};

const emptyInputSchema = z.object({}).strict();

const v2Schema = z
  .object({
    version: z.literal(2),
    title: z.string(),
    body: z.object({ text: z.string() }).strict(),
  })
  .strict();

export async function readBounded(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): Promise<unknown> {
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(
      await readViewerFile(stream, 1024 * 1024, signal),
    ),
  ) as unknown;
}

const bytes = (value: unknown) => {
  const encoded = new TextEncoder().encode(
    `${JSON.stringify(value, null, 2)}\n`,
  );
  if (encoded.byteLength > 1024 * 1024)
    throw new Error("Note entry exceeds 1048576 bytes");
  return encoded;
};

function saveNote(
  note: NoteModel,
  payload: unknown,
  { bundle, signal }: ViewerSaveContext,
): ViewerFilePatch | Promise<ViewerFilePatch> {
  const files = {
    [bundle.manifest.entry]: bytes(payload),
  };
  const previewPath = bundle.manifest.preview;
  if (!previewPath) return files;
  return (async () => {
    const preview = parseBundlePreview(
      await readViewerFile(
        await bundle.readFile(previewPath, signal ? { signal } : {}),
        PREVIEW_MANIFEST_MAX_BYTES,
        signal,
      ),
      PREVIEW_MANIFEST_MAX_BYTES,
    );
    return {
      ...files,
      ...createCardPreviewPatch({
        previewPath,
        preview: {
          ...preview,
          title: note.title,
          description: note.text.replace(/\s+/g, " ").trim().slice(0, 160),
        },
      }),
    };
  })();
}

export const noteV1: ViewerCodec<NoteModel, ViewerFilePatch> = {
  type: v1,
  async load(bundle, { signal }) {
    signal?.throwIfAborted();
    return noteSchema.parse(
      await readBounded(
        await bundle.readFile(bundle.manifest.entry, signal ? { signal } : {}),
        signal,
      ),
    );
  },
  save(model, { bundle, signal }) {
    signal?.throwIfAborted();
    const note = noteSchema.parse(model);
    return saveNote(note, note, { bundle, ...(signal ? { signal } : {}) });
  },
};

export const noteV2: ViewerCodec<NoteModel, ViewerFilePatch> = {
  type: v2,
  async load(bundle, { signal }) {
    signal?.throwIfAborted();
    const note = v2Schema.parse(
      await readBounded(
        await bundle.readFile(bundle.manifest.entry, signal ? { signal } : {}),
        signal,
      ),
    );
    return { title: note.title, text: note.body.text };
  },
  save(model, { bundle, signal }) {
    signal?.throwIfAborted();
    const note = noteSchema.parse(model);
    return saveNote(
      note,
      {
        version: 2,
        title: note.title,
        body: { text: note.text },
      },
      { bundle, ...(signal ? { signal } : {}) },
    );
  },
};

export interface ShowNoteOutput {
  readonly model: NoteModel;
  readonly blocks: readonly MarkdownBlock[];
  readonly summary: string;
}

export const showNoteQuery: ViewerQuery<NoteModel, Record<string, never>> = {
  description:
    "Show the shared note in the read-only Open Note view and return a plain-text summary with Markdown blocks.",
  input: emptyInputSchema,
  viewUri: NOTE_VIEWER_VIEW_URI,
  execute(model) {
    const blocks = parseMarkdownBlocks(model);
    const blockSummary = blocks
      .map(
        (block) =>
          `- [${block.id}] (${block.kind}) ${block.label}: ${block.excerpt}`,
      )
      .join("\n");
    const summary = [
      `# ${model.title || "(Untitled)"}`,
      "",
      "Blocks:",
      blockSummary,
      "",
      "Content:",
      model.text,
    ].join("\n");
    return {
      content: [{ type: "text", text: summary }],
      structuredContent: { model, blocks, summary },
    };
  },
};

export const readEntryQuery: ViewerQuery<NoteModel, Record<string, never>> = {
  description:
    "Read the current shared note. No other CID or path is accessible.",
  input: emptyInputSchema,
  execute: (model) => ({ content: [], structuredContent: { ...model } }),
};

export const updateNoteOperator: ViewerOperator<NoteModel, NoteModel> = {
  description:
    "Replace the shared validated note model in memory. Does not persist until save.",
  input: noteSchema,
  apply: (_prev, input) => ({
    model: { title: input.title, text: input.text },
  }),
};

export const noteViewer = defineViewer<NoteModel>({
  name: "ipab-open-note",
  version: "0.0.0",
  model: noteSchema,
  codecs: [noteV1, noteV2],
  queries: {
    show_note: showNoteQuery,
    read_entry: readEntryQuery,
  },
  operators: {
    update_note: updateNoteOperator,
  },
  views: [
    {
      resourceUri: NOTE_VIEWER_VIEW_URI,
      name: "viewer",
      description: "Read-only Open Note Markdown view with citations",
      entry: NOTE_VIEWER_ASSET_PATH,
    },
  ],
});
