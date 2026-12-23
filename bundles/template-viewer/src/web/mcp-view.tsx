import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import {
  bootViewer,
  mountViewerSelection,
  type BootViewerOptions,
  type McpAppHostContext,
  type ViewerViewMount,
  type ViewerRuntime,
  type ViewerSelectionController,
} from "@ipab/viewer-sdk/view";
import {
  hasChunkedTemplateFiles,
  hydrateTemplateModel,
} from "../shared/chunking.js";
import {
  areTemplateViewStatesEqual,
  isTemplateBundleViewData,
  isTemplateViewState,
  isValidTemplateLocator,
  type TemplateBundleViewData,
  type TemplateViewState,
} from "../shared/model.js";
import { viewer } from "../shared/viewer.js";

const APP_NAME = "ipab-template-viewer";
const APP_VERSION = "0.0.0";

function resolveTheme(context: McpAppHostContext, fallback: string): string {
  return typeof context.theme === "string" && context.theme.length > 0
    ? context.theme
    : fallback;
}

function renderStartupError(container: HTMLElement, message: string): void {
  const doc = container.ownerDocument;
  const shell = doc.createElement("div");
  shell.className = "mcp-template-shell";
  shell.setAttribute("data-theme", "light");
  const alert = doc.createElement("p");
  alert.className = "tv-render-error";
  alert.setAttribute("role", "alert");
  alert.textContent = message;
  shell.append(alert);
  container.replaceChildren(shell);
}

export interface McpTemplateAppProps {
  readonly runtime: ViewerRuntime<TemplateBundleViewData>;
}

export function McpTemplateApp({ runtime }: McpTemplateAppProps) {
  const selectionRoot = useRef<HTMLDivElement>(null);
  const selection = useRef<ViewerSelectionController | null>(null);
  const focusTargetRef = useRef<((locator: string) => void) | null>(null);
  const [meta, setMeta] = useState(runtime.current.meta);
  const syncDom = useCallback(() => selection.current?.syncDom(), []);
  const registerFocusTarget = useCallback(
    (handler: ((locator: string) => void) | null) => {
      focusTargetRef.current = handler;
    },
    [],
  );
  const [rawModel, setRawModel] = useState<unknown>(
    () => runtime.current.model,
  );
  const [data, setData] = useState<TemplateBundleViewData | null>(() =>
    isTemplateBundleViewData(runtime.current.model) &&
    !hasChunkedTemplateFiles(runtime.current.model)
      ? runtime.current.model
      : null,
  );
  const dataRef = useRef<TemplateBundleViewData | null>(data);
  dataRef.current = data;
  const hydrationCacheRef = useRef<{
    key: string;
    model: TemplateBundleViewData;
  } | null>(null);
  const [error, setError] = useState<string>(() =>
    isTemplateBundleViewData(runtime.current.model)
      ? ""
      : "Invalid template viewer payload.",
  );
  const [theme, setTheme] = useState<string>(() =>
    resolveTheme(runtime.hostContext, "light"),
  );

  const viewState = isTemplateViewState(meta.viewState) ? meta.viewState : null;
  const handleViewStateChange = useCallback(
    (next: TemplateViewState) => {
      const current = runtime.current.meta.viewState;
      if (
        isTemplateViewState(current) &&
        areTemplateViewStatesEqual(current, next)
      ) {
        return;
      }
      void runtime.setViewState(next).catch(() => {});
    },
    [runtime],
  );

  useEffect(() => {
    const unsubState = runtime.subscribe((next) => {
      setMeta(next.meta);
      setRawModel(next.model);
      if (!isTemplateBundleViewData(next.model)) {
        setData(null);
        setError("Invalid template viewer payload.");
      } else if (!hasChunkedTemplateFiles(next.model)) {
        setData(next.model);
        setError("");
      }
    });
    const unsubHost = runtime.subscribeHostContext((context) => {
      setTheme((prev) => resolveTheme(context, prev));
    });
    return () => {
      unsubState();
      unsubHost();
    };
  }, [runtime]);

  useEffect(() => {
    if (
      !isTemplateBundleViewData(rawModel) ||
      !hasChunkedTemplateFiles(rawModel)
    ) {
      return;
    }
    const cacheKey = `${rawModel.cid ?? rawModel.sourceLabel}:${rawModel.files.map((f) => `${f.sourcePath}:${f.contentSha256 ?? ""}`).join("|")}`;
    const cached = hydrationCacheRef.current;
    if (cached && cached.key === cacheKey) {
      setData(cached.model);
      setError("");
      return;
    }
    let cancelled = false;
    setData(null);
    setError("");
    void hydrateTemplateModel(rawModel, async (path, part) => {
      const result = await runtime.query("read_template_chunk", { path, part });
      if (result.isError) {
        const text = result.content.find((item) => item.type === "text")?.text;
        throw new Error(
          typeof text === "string" && text.length > 0
            ? text
            : `read_template_chunk failed for "${path}" part ${String(part)}`,
        );
      }
      return result.structuredContent;
    }).then(
      (hydrated) => {
        if (cancelled) return;
        hydrationCacheRef.current = { key: cacheKey, model: hydrated };
        setData(hydrated);
        setError("");
      },
      (reason: unknown) => {
        if (cancelled) return;
        setData(null);
        setError(
          reason instanceof Error
            ? reason.message
            : "Failed to load template file chunks.",
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [rawModel, runtime]);

  useEffect(() => {
    const root = selectionRoot.current;
    if (!root) return;
    const controller = mountViewerSelection(runtime, {
      strategy: {
        type: "dom",
        root,
        onFocusTarget(locator) {
          const alreadyMounted = Array.from(
            root.querySelectorAll("[data-ipab-target]"),
          ).some(
            (element) => element.getAttribute("data-ipab-target") === locator,
          );
          if (alreadyMounted) return;
          // Yield past any enclosing effect/render stack before synchronously committing DOM changes.
          return Promise.resolve().then(() => {
            const handler = focusTargetRef.current;
            if (!handler) return;
            flushSync(() => {
              handler(locator);
            });
          });
        },
        isTargetValid(locator) {
          const currentData = dataRef.current;
          return currentData
            ? isValidTemplateLocator(currentData, locator)
            : false;
        },
      },
      position: "bottom-right",
      zIndex: { overlay: 20, dock: 30 },
      document: root.ownerDocument,
    });
    selection.current = controller;
    controller.syncDom();
    return () => {
      selection.current = null;
      controller.dispose();
    };
  }, [runtime]);

  useEffect(syncDom);

  return (
    <div ref={selectionRoot} className="mcp-template-shell" data-theme={theme}>
      <dl className="tv-meta tv-session" aria-label="Session state">
        <div>
          <dt>Revision</dt>
          <dd>{meta.revision}</dd>
        </div>
        <div>
          <dt>Mode</dt>
          <dd>Read-only</dd>
        </div>
        <div>
          <dt>Bundle CID</dt>
          <dd>
            <code>{meta.bundle.cid}</code>
          </dd>
        </div>
      </dl>
      {error && (
        <p className="tv-render-error" role="alert">
          {error}
        </p>
      )}
      {data
        ? createElement(viewer, {
            key: meta.bundle.cid,
            data,
            onDomChange: syncDom,
            viewState,
            onViewStateChange: handleViewStateChange,
            onRegisterFocusTarget: registerFocusTarget,
          })
        : !error && (
            <p className="tv-empty" role="status">
              Loading template preview...
            </p>
          )}
    </div>
  );
}

export const mountTemplateView: ViewerViewMount<
  TemplateBundleViewData,
  HTMLElement
> = (container, runtime) => {
  const root = createRoot(container);
  root.render(createElement(McpTemplateApp, { runtime }));
  return () => {
    root.unmount();
  };
};

export interface MountMcpTemplateViewOptions {
  readonly boot?: typeof bootViewer;
  readonly window?: BootViewerOptions<
    TemplateBundleViewData,
    HTMLElement
  >["window"];
  readonly document?: BootViewerOptions<
    TemplateBundleViewData,
    HTMLElement
  >["document"];
  readonly targetOrigin?: string;
  readonly requestTimeoutMs?: number;
  readonly debounceMs?: number;
  readonly fallbackPollIntervalMs?: number;
}

export async function mountMcpTemplateView(
  container: HTMLElement,
  options: MountMcpTemplateViewOptions = {},
): Promise<{ dispose(): void }> {
  const boot = options.boot ?? bootViewer;
  try {
    return await boot<TemplateBundleViewData, HTMLElement>({
      appInfo: { name: APP_NAME, version: APP_VERSION },
      container,
      mount: mountTemplateView,
      ...(options.window ? { window: options.window } : {}),
      ...(options.document ? { document: options.document } : {}),
      ...(options.targetOrigin !== undefined
        ? { targetOrigin: options.targetOrigin }
        : {}),
      ...(options.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: options.requestTimeoutMs }
        : {}),
      ...(options.debounceMs !== undefined
        ? { debounceMs: options.debounceMs }
        : {}),
      ...(options.fallbackPollIntervalMs !== undefined
        ? { fallbackPollIntervalMs: options.fallbackPollIntervalMs }
        : {}),
    });
  } catch (reason: unknown) {
    renderStartupError(
      container,
      reason instanceof Error
        ? reason.message
        : "Template viewer startup failed.",
    );
    throw reason;
  }
}

if (typeof document !== "undefined") {
  const host = document.getElementById("ipab-mcp-viewer");
  if (host) {
    void mountMcpTemplateView(host).catch(() => {});
  }
}
