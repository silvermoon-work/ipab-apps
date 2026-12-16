import {
  bootViewerView,
  type BootViewerViewOptions,
  type McpAppHostContext,
  type ViewerViewMount,
  type ViewerViewRuntime,
} from "@ipab/open-sdk/viewer/view";
import { webAppModelSchema, type WebAppModel } from "../shared/model.js";
import { buildWebAppSrcdoc } from "../shared/srcdoc.js";

const APP_NAME = "ipab-web-app";
const APP_VERSION = "0.0.0";

function resolveTheme(context: McpAppHostContext, fallback: string): string {
  return typeof context.theme === "string" && context.theme.length > 0
    ? context.theme
    : fallback;
}

export function mountWebApp(
  container: HTMLElement,
  value: unknown,
): { readonly update: (next: unknown) => void; readonly dispose: () => void } {
  const doc = container.ownerDocument;
  const win = doc.defaultView;

  let model = webAppModelSchema.parse(value);
  let currentPage = model.descriptor.entry;

  const shell = doc.createElement("div");
  shell.className = "web-app-shell";

  const header = doc.createElement("header");
  const title = doc.createElement("h1");
  const entry = doc.createElement("span");
  const reload = doc.createElement("button");
  reload.type = "button";
  reload.textContent = "Reload";

  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.referrerPolicy = "no-referrer";

  const renderPage = (pagePath: string) => {
    currentPage = pagePath;
    title.textContent = model.descriptor.title;
    entry.textContent = pagePath;
    frame.title = model.descriptor.title;
    frame.srcdoc = buildWebAppSrcdoc(model, pagePath);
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
    if (target) {
      renderPage(target.path);
    }
  };

  win?.addEventListener("message", onMessage);
  header.append(title, entry, reload);
  shell.append(header, frame);
  container.replaceChildren(shell);
  renderPage(currentPage);

  return {
    update(next: unknown) {
      model = webAppModelSchema.parse(next);
      const stillExists = model.assets.some(
        (asset) =>
          asset.path === currentPage && asset.mimeType.startsWith("text/html"),
      );
      renderPage(stillExists ? currentPage : model.descriptor.entry);
    },
    dispose() {
      win?.removeEventListener("message", onMessage);
      container.replaceChildren();
    },
  };
}

export const mountWebAppView: ViewerViewMount<WebAppModel, HTMLElement> = (
  container,
  runtime: ViewerViewRuntime<WebAppModel>,
) => {
  const mounted = mountWebApp(container, runtime.current.model);
  const applyTheme = (context: McpAppHostContext) => {
    const shell = container.querySelector<HTMLElement>(".web-app-shell");
    if (shell) {
      shell.setAttribute("data-theme", resolveTheme(context, "light"));
    }
  };
  applyTheme(runtime.hostContext);

  const unsubState = runtime.subscribe((next) => {
    mounted.update(next.model);
  });
  const unsubHost = runtime.subscribeHostContext((context) => {
    applyTheme(context);
  });

  return () => {
    unsubState();
    unsubHost();
    mounted.dispose();
  };
};

export interface BootWebAppOptions {
  readonly boot?: typeof bootViewerView;
  readonly window?: BootViewerViewOptions<WebAppModel, HTMLElement>["window"];
  readonly document?: BootViewerViewOptions<
    WebAppModel,
    HTMLElement
  >["document"];
}

export async function bootWebApp(
  container: HTMLElement,
  options: BootWebAppOptions = {},
): Promise<{ dispose(): void }> {
  const boot = options.boot ?? bootViewerView;
  return await boot<WebAppModel, HTMLElement>({
    appInfo: { name: APP_NAME, version: APP_VERSION },
    container,
    mount: mountWebAppView,
    ...(options.window ? { window: options.window } : {}),
    ...(options.document ? { document: options.document } : {}),
  });
}
