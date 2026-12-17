import {
  bootViewer,
  mountViewerSelection,
  type ViewerRuntime,
  type ViewerViewMount,
} from "@ipab/viewer-sdk/view";
import { parseMarkdownBlocks, type MarkdownBlock } from "./markdown-blocks.js";
import type { NoteModel } from "./model.js";

export interface MountMcpNoteViewOptions {
  readonly root?: HTMLElement;
  readonly document?: Document;
  readonly window?: Window;
  readonly pollIntervalMs?: number;
  readonly updateDebounceMs?: number;
}

export interface McpNoteViewHandle {
  readonly runtime: ViewerRuntime<NoteModel>;
  dispose(): void;
}

function renderBlock(doc: Document, block: MarkdownBlock): HTMLElement {
  const tag =
    block.kind === "title"
      ? "h1"
      : block.kind === "heading"
        ? `h${String(block.level ?? 2)}`
        : block.kind === "code"
          ? "pre"
          : block.kind === "quote"
            ? "blockquote"
            : "p";
  const node = doc.createElement(tag);
  node.className = "block-item";
  node.dataset["ipabTarget"] = block.id;
  node.dataset["ipabLabel"] = block.label;
  node.dataset["ipabKind"] = block.kind;
  node.dataset["ipabExcerpt"] = block.excerpt;
  node.textContent =
    block.kind === "title" || block.kind === "heading"
      ? block.label
      : block.raw;
  return node;
}

export function createNoteViewMount(options?: {
  readonly onReady?: (runtime: ViewerRuntime<NoteModel>) => void;
}): ViewerViewMount<NoteModel, HTMLElement> {
  return (container, runtime) => {
    const doc = container.ownerDocument;
    container.innerHTML = `<header class="header">
  <strong>Open Note</strong>
  <div class="meta">
    <span class="badge" id="revision"></span>
    <span class="badge" id="dirty-badge"></span>
    <span class="badge">Read-only</span>
    <span class="badge cid-meta" id="confirmed-cid"></span>
  </div>
</header>
<main class="blocks" id="blocks"></main>
<p class="status" id="status" role="status"></p>`;

    const revision = container.querySelector<HTMLElement>("#revision")!;
    const dirty = container.querySelector<HTMLElement>("#dirty-badge")!;
    const confirmedCid =
      container.querySelector<HTMLElement>("#confirmed-cid")!;
    const blocks = container.querySelector<HTMLElement>("#blocks")!;
    const status = container.querySelector<HTMLElement>("#status")!;

    function render(): void {
      const { model, meta } = runtime.current;
      revision.textContent = `rev ${String(meta.revision)}`;
      dirty.textContent = meta.dirty ? "dirty" : "clean";
      confirmedCid.textContent = `confirmed: ${meta.confirmedCid}`;
      blocks.replaceChildren(
        ...parseMarkdownBlocks(model).map((block) => renderBlock(doc, block)),
      );
      status.textContent =
        meta.status === "open" ? "Connected." : "Session ended. Snapshot only.";
    }

    render();
    // Render before the selection subscriber resolves Agent citation locators.
    const unsubscribe = runtime.subscribe(() => {
      render();
      selection.syncDom();
    });
    const selection = mountViewerSelection(runtime, {
      strategy: { type: "dom", root: blocks },
      document: doc,
      ...(doc.defaultView ? { window: doc.defaultView } : {}),
      position: "bottom-right",
      zIndex: { overlay: 20, dock: 30 },
    });
    options?.onReady?.(runtime);

    return () => {
      unsubscribe();
      selection.dispose();
    };
  };
}

export const mountNoteView: ViewerViewMount<NoteModel, HTMLElement> =
  createNoteViewMount();

export async function mountMcpNoteView(
  options: MountMcpNoteViewOptions = {},
): Promise<McpNoteViewHandle> {
  const doc = options.document ?? document;
  const win = options.window ?? window;
  const root = options.root ?? doc.getElementById("open-note-root") ?? doc.body;
  let capturedRuntime: ViewerRuntime<NoteModel> | undefined;
  const booted = await bootViewer<NoteModel, HTMLElement>({
    appInfo: { name: "ipab-open-note", version: "0.0.0" },
    container: root,
    window: win,
    document: doc,
    ...(options.updateDebounceMs !== undefined
      ? { debounceMs: options.updateDebounceMs }
      : {}),
    ...(options.pollIntervalMs !== undefined
      ? { fallbackPollIntervalMs: options.pollIntervalMs }
      : {}),
    mount: createNoteViewMount({
      onReady(runtime) {
        capturedRuntime = runtime;
      },
    }),
  });
  if (!capturedRuntime) {
    booted.dispose();
    throw new Error("Open Note did not mount");
  }
  return {
    runtime: capturedRuntime,
    dispose() {
      booted.dispose();
    },
  };
}

if (
  typeof document !== "undefined" &&
  typeof window !== "undefined" &&
  document.getElementById("open-note-root")
) {
  void mountMcpNoteView().catch((error: unknown) => {
    const status =
      document.getElementById("status") ??
      document.getElementById("open-note-root");
    if (status) {
      status.textContent =
        error instanceof Error ? error.message : "Failed to mount Open Note";
    }
  });
}
