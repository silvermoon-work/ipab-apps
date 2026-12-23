import {
  bootViewer,
  mountViewerSelection,
  type BootViewerOptions,
  type ViewerRuntime,
  type ViewerSelectionItem,
  type ViewerSelectionTarget,
  type ViewerViewMount,
} from "@ipab/viewer-sdk/view";
import {
  hasChunkedWebAppAssets,
  hydrateWebAppModel,
} from "../shared/chunking.js";
import {
  webAppModelSchema,
  webAppViewStateSchema,
  type WebAppModel,
} from "../shared/model.js";
import { buildWebAppSrcdoc } from "../shared/srcdoc.js";

const APP_NAME = "ipab-webapp-viewer";
const APP_VERSION = "0.0.0";

interface IframeSelectionPayload {
  readonly id?: unknown;
  readonly locator?: unknown;
  readonly kind?: unknown;
  readonly pagePath?: unknown;
  readonly selector?: unknown;
  readonly tag?: unknown;
  readonly text?: unknown;
  readonly htmlExcerpt?: unknown;
  readonly rect?: unknown;
}

interface ParsedCitationTarget {
  readonly pagePath: string;
  readonly selector: string;
}

function parseCitationTarget(
  locator: string,
  currentPage: string,
  htmlPages: ReadonlySet<string>,
): ParsedCitationTarget {
  const hashIdx = locator.indexOf("#");
  if (hashIdx > 0) {
    const maybePage = locator.slice(0, hashIdx);
    const rest = locator.slice(hashIdx + 1);
    if (htmlPages.has(maybePage)) {
      const selector = rest.replace(/@text:[^@]+$/, "");
      return { pagePath: maybePage, selector };
    }
  }
  return {
    pagePath: currentPage,
    selector: locator.replace(/@text:[^@]+$/, ""),
  };
}

function formatSelectionLabel(
  selector: string,
  tag: string,
  text: string,
): string {
  const trimmed = text.trim();
  if (trimmed) {
    const shortText =
      trimmed.length > 36 ? `${trimmed.slice(0, 35)}…` : trimmed;
    return `${tag || selector}: ${shortText}`;
  }
  return selector || tag || "element";
}

function toViewerSelectionTarget(
  raw: IframeSelectionPayload,
  fallbackPage: string,
): ViewerSelectionTarget | null {
  const selector =
    typeof raw.selector === "string" && raw.selector.trim()
      ? raw.selector.trim()
      : "";
  if (!selector) return null;
  const pagePath =
    typeof raw.pagePath === "string" && raw.pagePath.trim()
      ? raw.pagePath.trim()
      : fallbackPage;
  const kind = raw.kind === "text" ? "text" : "element";
  const id = typeof raw.id === "string" && raw.id ? raw.id : "1";
  const locator =
    typeof raw.locator === "string" && raw.locator.trim()
      ? raw.locator.trim()
      : kind === "text"
        ? `${pagePath}#${selector}@text:${id}`
        : `${pagePath}#${selector}`;
  const tag = typeof raw.tag === "string" ? raw.tag.trim() : "";
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  const htmlExcerpt =
    typeof raw.htmlExcerpt === "string" ? raw.htmlExcerpt.trim() : "";
  const excerpt = (text || htmlExcerpt).slice(0, 240);
  const rect =
    raw.rect && typeof raw.rect === "object"
      ? (raw.rect as Record<string, unknown>)
      : null;
  const x = typeof rect?.x === "number" ? rect.x : null;
  const y = typeof rect?.y === "number" ? rect.y : null;
  const width = typeof rect?.width === "number" ? rect.width : null;
  const height = typeof rect?.height === "number" ? rect.height : null;

  return {
    locator,
    label: formatSelectionLabel(selector, tag, text),
    kind,
    ...(excerpt ? { excerpt } : {}),
    ...(x !== null &&
    y !== null &&
    width !== null &&
    height !== null &&
    width > 0 &&
    height > 0
      ? { region: { x, y, width, height, unit: "px" as const } }
      : {}),
  };
}

export interface MountWebAppOptions {
  readonly onRender?: () => void;
  readonly onPageChange?: (pagePath: string) => void;
  readonly onIframeSelections?: (
    targets: readonly ViewerSelectionTarget[],
  ) => void;
  readonly onIframeSelectMode?: (enabled: boolean) => void;
}

export function mountWebApp(
  container: HTMLElement,
  value: unknown,
  options: MountWebAppOptions = {},
): {
  readonly update: (next: unknown) => void;
  readonly navigateTo: (pagePath: string) => void;
  readonly setSelectMode: (enabled: boolean) => void;
  readonly syncCitations: (items: readonly ViewerSelectionItem[]) => void;
  readonly focusCitation: (
    locator: string,
    focusOptions?: { readonly scroll?: boolean },
  ) => void;
  readonly dispose: () => void;
} {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  let model = webAppModelSchema.parse(value);
  let currentPage = model.descriptor.entry;
  let selectMode = false;
  let latestCitations: readonly ViewerSelectionItem[] = [];
  let pendingFocus: {
    readonly locator: string;
    readonly scroll: boolean;
  } | null = null;

  const shell = doc.createElement("div");
  shell.className = "web-app-shell";
  const header = doc.createElement("header");
  header.className = "web-app-header";
  const title = doc.createElement("strong");
  const page = doc.createElement("span");
  const status = doc.createElement("span");
  status.className = "web-app-status";
  status.setAttribute("role", "status");
  const reload = doc.createElement("button");
  reload.type = "button";
  reload.textContent = "Reload";
  const stage = doc.createElement("section");
  stage.className = "web-app-stage";
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.referrerPolicy = "no-referrer";
  stage.append(frame);
  header.append(title, page, status, reload);
  shell.append(header, stage);
  container.replaceChildren(shell);

  const htmlPages = () =>
    new Set(
      model.assets
        .filter((asset) => asset.mimeType.startsWith("text/html"))
        .map((asset) => asset.path),
    );

  const postToFrame = (message: Record<string, unknown>) => {
    frame.contentWindow?.postMessage(message, "*");
  };

  const pushCitationsToFrame = () => {
    const pages = htmlPages();
    const mapped = latestCitations
      .map((item) => {
        const parsed = parseCitationTarget(item.locator, currentPage, pages);
        if (parsed.pagePath !== currentPage || !parsed.selector) return null;
        return {
          ref: item.ref,
          locator: item.locator,
          selector: parsed.selector,
          label: item.label,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    postToFrame({ type: "ipab-web-app:sync-citations", citations: mapped });
  };

  const sendFocusToFrame = (locator: string, scroll: boolean) => {
    const parsed = parseCitationTarget(locator, currentPage, htmlPages());
    if (parsed.pagePath !== currentPage) {
      pendingFocus = { locator, scroll };
      renderPage(parsed.pagePath);
      options.onPageChange?.(parsed.pagePath);
      return;
    }
    postToFrame({
      type: "ipab-web-app:focus-citation",
      locator,
      selector: parsed.selector,
      scroll,
    });
  };

  const renderPage = (pagePath: string) => {
    currentPage = pagePath;
    title.textContent = model.descriptor.title;
    page.textContent = pagePath;
    frame.title = model.descriptor.title;
    if (hasChunkedWebAppAssets(model)) {
      reload.disabled = true;
      frame.removeAttribute("srcdoc");
      return;
    }
    reload.disabled = false;
    frame.srcdoc = buildWebAppSrcdoc(model, pagePath);
    options.onRender?.();
  };

  frame.addEventListener("load", () => {
    if (selectMode) {
      postToFrame({ type: "ipab-web-app:set-select-mode", enabled: true });
    }
    if (latestCitations.length > 0) {
      pushCitationsToFrame();
    }
    if (pendingFocus) {
      const target = pendingFocus;
      pendingFocus = null;
      sendFocusToFrame(target.locator, target.scroll);
    }
  });

  frame.addEventListener("mouseleave", () => {
    postToFrame({ type: "ipab-web-app:hide-hover" });
  });

  reload.addEventListener("click", () => {
    renderPage(currentPage);
  });

  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    const data: unknown = event.data;
    if (!data || typeof data !== "object" || !("type" in data)) return;
    const msg = data as Record<string, unknown>;
    if (msg.type === "ipab-web-app:navigate" && typeof msg.path === "string") {
      const target = model.assets.find(
        (asset) =>
          asset.path === msg.path && asset.mimeType.startsWith("text/html"),
      );
      if (target) {
        renderPage(target.path);
        options.onPageChange?.(target.path);
      }
    } else if (
      msg.type === "ipab-web-app:selections" &&
      Array.isArray(msg.selections)
    ) {
      const targets = (msg.selections as IframeSelectionPayload[])
        .map((item) => toViewerSelectionTarget(item, currentPage))
        .filter((item): item is ViewerSelectionTarget => item !== null);
      options.onIframeSelections?.(targets);
    } else if (
      msg.type === "ipab-web-app:select-mode" &&
      typeof msg.enabled === "boolean"
    ) {
      selectMode = msg.enabled;
      options.onIframeSelectMode?.(msg.enabled);
    }
  };
  win?.addEventListener("message", onMessage);
  renderPage(currentPage);

  return {
    update(next) {
      const nextModel = webAppModelSchema.parse(next);
      if (JSON.stringify(nextModel) === JSON.stringify(model)) return;
      const sameBundle = nextModel.bundleCid === model.bundleCid;
      model = nextModel;
      const stillExists = model.assets.some(
        (asset) =>
          asset.path === currentPage && asset.mimeType.startsWith("text/html"),
      );
      renderPage(
        sameBundle && stillExists ? currentPage : model.descriptor.entry,
      );
    },
    navigateTo(pagePath) {
      if (pagePath === currentPage) return;
      if (!htmlPages().has(pagePath)) return;
      renderPage(pagePath);
    },
    setSelectMode(enabled) {
      selectMode = enabled;
      postToFrame({ type: "ipab-web-app:set-select-mode", enabled });
    },
    syncCitations(items) {
      latestCitations = items;
      pushCitationsToFrame();
    },
    focusCitation(locator, focusOptions) {
      sendFocusToFrame(locator, focusOptions?.scroll ?? true);
    },
    dispose() {
      win?.removeEventListener("message", onMessage);
      container.replaceChildren();
    },
  };
}

export const mountWebAppView: ViewerViewMount<WebAppModel, HTMLElement> = (
  container,
  runtime: ViewerRuntime<WebAppModel>,
) => {
  const selectionRef: {
    current?: ReturnType<typeof mountViewerSelection>;
  } = {};
  const mounted = mountWebApp(container, runtime.current.model, {
    onPageChange(pagePath) {
      const parsed = webAppViewStateSchema.safeParse(
        runtime.current.meta.viewState,
      );
      if (parsed.success && parsed.data.currentPage === pagePath) return;
      void runtime.setViewState({ currentPage: pagePath }).catch(() => {});
    },
    onIframeSelections(targets) {
      selectionRef.current?.setTargets(targets);
    },
    onIframeSelectMode(enabled) {
      selectionRef.current?.setPicking(enabled);
    },
  });
  const shell = container.querySelector<HTMLElement>(".web-app-shell")!;
  const status = container.querySelector<HTMLElement>(".web-app-status")!;
  let lastBundleCid: string | undefined;
  let lastViewStateSeq: number | undefined;
  let hydrationSeq = 0;
  let disposed = false;
  const hydratedModels = new Map<string, WebAppModel>();

  const commitResolvedModel = (
    state: typeof runtime.current,
    resolvedModel: WebAppModel,
  ) => {
    const bundleChanged =
      lastBundleCid !== undefined && lastBundleCid !== resolvedModel.bundleCid;
    lastBundleCid = resolvedModel.bundleCid;
    mounted.update(resolvedModel);
    const seqChanged = state.meta.viewStateSeq !== lastViewStateSeq;
    lastViewStateSeq = state.meta.viewStateSeq;
    if (!bundleChanged || seqChanged) {
      const parsedViewState = webAppViewStateSchema.safeParse(
        state.meta.viewState,
      );
      if (parsedViewState.success) {
        mounted.navigateTo(parsedViewState.data.currentPage);
      }
    }
    const { revision, bundleCid } = state.meta;
    status.textContent = `Revision ${String(revision)} · Read-only · ${bundleCid}`;
  };

  const applyState = (state: typeof runtime.current) => {
    if (!hasChunkedWebAppAssets(state.model)) {
      hydrationSeq += 1;
      commitResolvedModel(state, state.model);
      return;
    }
    const cached = hydratedModels.get(state.model.bundleCid);
    if (cached) {
      commitResolvedModel(state, cached);
      return;
    }
    if (
      lastBundleCid !== undefined &&
      lastBundleCid !== state.model.bundleCid
    ) {
      mounted.update(state.model);
    }
    const seq = ++hydrationSeq;
    status.textContent = `Loading Web App assets… · ${state.meta.bundleCid}`;
    void hydrateWebAppModel(state.model, async (path, part) => {
      const result = await runtime.query("read_asset_chunk", { path, part });
      if (result.isError) {
        const text = result.content.find((item) => item.type === "text")?.text;
        throw new Error(
          typeof text === "string" && text.length > 0
            ? text
            : `read_asset_chunk failed for "${path}" part ${String(part)}`,
        );
      }
      return result.structuredContent;
    }).then(
      (hydrated) => {
        if (disposed || seq !== hydrationSeq) return;
        hydratedModels.set(hydrated.bundleCid, hydrated);
        commitResolvedModel(state, hydrated);
      },
      (error: unknown) => {
        if (disposed || seq !== hydrationSeq) return;
        const message = error instanceof Error ? error.message : String(error);
        status.textContent = `Failed to load Web App assets: ${message}`;
      },
    );
  };
  applyState(runtime.current);
  const unsubState = runtime.subscribe((next) => {
    applyState(next);
  });
  const selection = mountViewerSelection(runtime, {
    strategy: {
      type: "custom",
      onPickingChange(picking) {
        shell.dataset.picking = String(picking);
        mounted.setSelectMode(picking);
      },
      onSelectionsChange(items) {
        mounted.syncCitations(items);
      },
      onFocusTarget(locator, focusOptions) {
        mounted.focusCitation(locator, focusOptions);
      },
    },
    document: container.ownerDocument,
    position: "bottom-right",
    zIndex: { overlay: 20, dock: 30 },
  });
  selectionRef.current = selection;
  const applyTheme = (context: typeof runtime.hostContext) => {
    shell.dataset.theme =
      typeof context.theme === "string" && context.theme.length > 0
        ? context.theme
        : "light";
  };
  applyTheme(runtime.hostContext);
  const unsubHost = runtime.subscribeHostContext(applyTheme);

  return () => {
    disposed = true;
    hydrationSeq += 1;
    unsubState();
    unsubHost();
    selection.dispose();
    mounted.dispose();
  };
};

export interface BootWebAppOptions {
  readonly boot?: typeof bootViewer;
  readonly window?: BootViewerOptions<WebAppModel, HTMLElement>["window"];
  readonly document?: BootViewerOptions<WebAppModel, HTMLElement>["document"];
}

export async function bootWebApp(
  container: HTMLElement,
  options: BootWebAppOptions = {},
): Promise<{ dispose(): void }> {
  const boot = options.boot ?? bootViewer;
  return await boot<WebAppModel, HTMLElement>({
    appInfo: { name: APP_NAME, version: APP_VERSION },
    container,
    mount: mountWebAppView,
    ...(options.window ? { window: options.window } : {}),
    ...(options.document ? { document: options.document } : {}),
  });
}
