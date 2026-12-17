import {
  bootViewer,
  mountViewerSelection,
  type BootViewerOptions,
  type ViewerRuntime,
  type ViewerViewMount,
} from "@ipab/viewer-sdk/view";
import { webAppModelSchema, type WebAppModel } from "../shared/model.js";
import { buildWebAppSrcdoc } from "../shared/srcdoc.js";

const APP_NAME = "ipab-web-app";
const APP_VERSION = "0.0.0";

function annotate(
  element: HTMLElement,
  target: string,
  label: string,
  kind: string,
  excerpt: string,
): void {
  element.dataset.ipabTarget = target;
  element.dataset.ipabLabel = label;
  element.dataset.ipabKind = kind;
  element.dataset.ipabExcerpt = excerpt;
}

export function mountWebApp(
  container: HTMLElement,
  value: unknown,
  options: { readonly onRender?: () => void } = {},
): {
  readonly update: (next: unknown) => void;
  readonly dispose: () => void;
} {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  let model = webAppModelSchema.parse(value);
  let currentPage = model.descriptor.entry;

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

  const renderPage = (pagePath: string) => {
    currentPage = pagePath;
    title.textContent = model.descriptor.title;
    page.textContent = pagePath;
    frame.title = model.descriptor.title;
    annotate(
      header,
      "web-app:header",
      "Web App",
      "header",
      model.descriptor.title,
    );
    annotate(title, "web-app:title", "Title", "text", model.descriptor.title);
    annotate(page, "web-app:page", "Page", "text", pagePath);
    annotate(
      stage,
      `web-app:stage:${pagePath}`,
      model.descriptor.title,
      "region",
      `Page: ${pagePath}. Isolated iframe; regions are relative to this stage.`,
    );
    frame.srcdoc = buildWebAppSrcdoc(model, pagePath);
    options.onRender?.();
  };

  reload.addEventListener("click", () => {
    renderPage(currentPage);
  });
  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    const data: unknown = event.data;
    if (
      !data ||
      typeof data !== "object" ||
      !("type" in data) ||
      data.type !== "ipab-web-app:navigate" ||
      !("path" in data) ||
      typeof data.path !== "string"
    ) {
      return;
    }
    const target = model.assets.find(
      (asset) =>
        asset.path === data.path && asset.mimeType.startsWith("text/html"),
    );
    if (target) renderPage(target.path);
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
  let syncDom = () => {};
  const mounted = mountWebApp(container, runtime.current.model, {
    onRender: () => {
      syncDom();
    },
  });
  const shell = container.querySelector<HTMLElement>(".web-app-shell")!;
  const status = container.querySelector<HTMLElement>(".web-app-status")!;
  const applyState = (state: typeof runtime.current) => {
    mounted.update(state.model);
    const { revision, dirty, confirmedCid } = state.meta;
    status.textContent = `Revision ${String(revision)} · ${dirty ? "Dirty" : "Clean"} · Confirmed ${confirmedCid}`;
    annotate(status, "web-app:status", "Status", "status", status.textContent);
  };
  applyState(runtime.current);
  const unsubState = runtime.subscribe((next) => {
    applyState(next);
    syncDom();
  });
  const selection = mountViewerSelection(runtime, {
    strategy: {
      type: "dom",
      root: container,
      onPickingChange(picking) {
        shell.dataset.picking = String(picking);
      },
    },
    document: container.ownerDocument,
    position: "bottom-right",
    zIndex: { overlay: 20, dock: 30 },
  });
  syncDom = () => {
    selection.syncDom();
  };
  const applyTheme = (context: typeof runtime.hostContext) => {
    shell.dataset.theme =
      typeof context.theme === "string" && context.theme.length > 0
        ? context.theme
        : "light";
  };
  applyTheme(runtime.hostContext);
  const unsubHost = runtime.subscribeHostContext(applyTheme);

  return () => {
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
