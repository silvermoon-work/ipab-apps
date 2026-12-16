import {
  bootViewerView,
  type BootViewerViewOptions,
  type McpAppHostContext,
  type ViewerViewMount,
  type ViewerViewRuntime,
} from "@ipab/open-sdk/viewer/view";
import { z } from "zod";
import {
  formatSelectionsModelContext,
  webAppModelSchema,
  webAppSelectionSchema,
  type WebAppModel,
  type WebAppSelection,
} from "../shared/model.js";
import { buildWebAppSrcdoc } from "../shared/srcdoc.js";

const APP_NAME = "ipab-web-app";
const APP_VERSION = "0.0.0";
const DOCK_MARGIN = 14;
const DOCK_SIZE = 40;
const DRAG_THRESHOLD_PX = 4;

const selectionsArraySchema = z.array(webAppSelectionSchema).max(32);

const SVG_NS = "http://www.w3.org/2000/svg";

const GLYPHS = {
  dock: "M3 4.5h10M3 8h10M3 11.5h6",
  inspect:
    "M2.5 8.5V3.5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1V6.5M8.5 8.5l5 2-2.2.8-.8 2.2-2-5Z",
  clear: "M4 4l8 8M12 4l-8 8",
  reload: "M13 8a5 5 0 1 1-1.35-3.4M13 2.5v2.6h-2.6",
} as const;

function createGlyphSvg(doc: Document, pathData: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", pathData);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.6");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function resolveTheme(context: McpAppHostContext, fallback: string): string {
  return typeof context.theme === "string" && context.theme.length > 0
    ? context.theme
    : fallback;
}

export interface MountWebAppOptions {
  readonly onSelectionsChange?: (
    selections: readonly WebAppSelection[],
  ) => void;
}

export function mountWebApp(
  container: HTMLElement,
  value: unknown,
  options: MountWebAppOptions = {},
): { readonly update: (next: unknown) => void; readonly dispose: () => void } {
  const doc = container.ownerDocument;
  const win = doc.defaultView;

  let model = webAppModelSchema.parse(value);
  let currentPage = model.descriptor.entry;
  let selectMode = false;
  let activeSelections: readonly WebAppSelection[] = [];

  const shell = doc.createElement("div");
  shell.className = "web-app-shell";

  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.referrerPolicy = "no-referrer";
  frame.addEventListener("mouseleave", () => {
    frame.contentWindow?.postMessage({ type: "ipab-web-app:hide-hover" }, "*");
  });

  const dock = doc.createElement("div");
  dock.className = "floating-dock";
  dock.setAttribute("data-side", "right");
  dock.setAttribute("data-vside", "bottom");
  dock.setAttribute("data-mode", "normal");

  const anchorBtn = doc.createElement("button");
  anchorBtn.type = "button";
  anchorBtn.className = "glyph-btn dock-anchor";
  anchorBtn.setAttribute("aria-label", "Inspect");
  anchorBtn.title = "Inspect (drag to move)";

  const anchorIcon = doc.createElement("span");
  anchorIcon.className = "glyph-icon";
  anchorIcon.replaceChildren(createGlyphSvg(doc, GLYPHS.dock));

  const countBadge = doc.createElement("span");
  countBadge.className = "dock-badge";
  countBadge.hidden = true;

  anchorBtn.append(anchorIcon, countBadge);

  const actions = doc.createElement("div");
  actions.className = "dock-actions";
  actions.setAttribute("role", "toolbar");
  actions.setAttribute("aria-label", "Web App controls");

  const selectBtn = doc.createElement("button");
  selectBtn.type = "button";
  selectBtn.className = "glyph-btn select-btn";
  selectBtn.setAttribute("aria-label", "Inspect");
  selectBtn.setAttribute("aria-pressed", "false");
  selectBtn.title = "Inspect";
  selectBtn.append(createGlyphSvg(doc, GLYPHS.inspect));

  const clearBtn = doc.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "glyph-btn clear-btn";
  clearBtn.setAttribute("aria-label", "Clear");
  clearBtn.title = "Clear";
  clearBtn.hidden = true;
  clearBtn.append(createGlyphSvg(doc, GLYPHS.clear));

  const reloadBtn = doc.createElement("button");
  reloadBtn.type = "button";
  reloadBtn.className = "glyph-btn reload-btn";
  reloadBtn.setAttribute("aria-label", "Reload");
  reloadBtn.title = "Reload";
  reloadBtn.append(createGlyphSvg(doc, GLYPHS.reload));

  actions.append(selectBtn, clearBtn, reloadBtn);

  const selectionPanel = doc.createElement("div");
  selectionPanel.className = "dock-selections";
  selectionPanel.setAttribute("role", "status");
  selectionPanel.hidden = true;

  dock.append(anchorBtn, actions, selectionPanel);

  let dockX: number | null = null;
  let dockY: number | null = null;

  const viewportSize = () => ({
    width: win && win.innerWidth > 0 ? win.innerWidth : 800,
    height: win && win.innerHeight > 0 ? win.innerHeight : 600,
  });

  const applyDockPosition = (x: number, y: number) => {
    const vp = viewportSize();
    dockX = clamp(x, DOCK_MARGIN, vp.width - DOCK_SIZE - DOCK_MARGIN);
    dockY = clamp(y, DOCK_MARGIN, vp.height - DOCK_SIZE - DOCK_MARGIN);
    dock.style.left = `${String(Math.round(dockX))}px`;
    dock.style.top = `${String(Math.round(dockY))}px`;
    dock.style.right = "auto";
    dock.style.bottom = "auto";
    dock.setAttribute(
      "data-side",
      dockX + DOCK_SIZE / 2 < vp.width / 2 ? "left" : "right",
    );
    dock.setAttribute(
      "data-vside",
      dockY + DOCK_SIZE / 2 < vp.height / 2 ? "top" : "bottom",
    );
  };

  let dragging = false;
  let moved = false;
  let pointerId: number | null = null;
  let startClientX = 0;
  let startClientY = 0;
  let originX = 0;
  let originY = 0;

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const rect = dock.getBoundingClientRect();
    const vp = viewportSize();
    originX =
      dockX ??
      (rect.width > 0 ? rect.left : vp.width - DOCK_SIZE - DOCK_MARGIN);
    originY =
      dockY ??
      (rect.height > 0 ? rect.top : vp.height - DOCK_SIZE - DOCK_MARGIN);
    startClientX = event.clientX;
    startClientY = event.clientY;
    dragging = true;
    moved = false;
    pointerId = event.pointerId;
    if (typeof anchorBtn.setPointerCapture === "function") {
      anchorBtn.setPointerCapture(event.pointerId);
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!dragging) return;
    const dx = event.clientX - startClientX;
    const dy = event.clientY - startClientY;
    if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    if (!moved) {
      moved = true;
      shell.classList.add("is-dragging");
      dock.classList.add("is-dragging");
    }
    applyDockPosition(originX + dx, originY + dy);
  };

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    shell.classList.remove("is-dragging");
    dock.classList.remove("is-dragging");
    if (
      pointerId !== null &&
      typeof anchorBtn.releasePointerCapture === "function"
    ) {
      try {
        anchorBtn.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    pointerId = null;
  };

  const onResize = () => {
    if (dockX !== null && dockY !== null) {
      applyDockPosition(dockX, dockY);
    }
  };

  anchorBtn.addEventListener("pointerdown", onPointerDown);
  win?.addEventListener("pointermove", onPointerMove);
  win?.addEventListener("pointerup", endDrag);
  win?.addEventListener("pointercancel", endDrag);
  win?.addEventListener("resize", onResize);

  const syncSelectMode = (enabled: boolean, notifyFrame: boolean) => {
    selectMode = enabled;
    dock.setAttribute("data-mode", enabled ? "inspect" : "normal");
    selectBtn.setAttribute("aria-pressed", enabled ? "true" : "false");
    anchorBtn.setAttribute("aria-pressed", enabled ? "true" : "false");
    anchorIcon.replaceChildren(
      createGlyphSvg(doc, enabled ? GLYPHS.inspect : GLYPHS.dock),
    );
    anchorBtn.title = enabled
      ? "Inspecting — click to stop (drag to move)"
      : `${model.descriptor.title} (${currentPage}) — drag to move`;
    if (notifyFrame) {
      frame.contentWindow?.postMessage(
        { type: "ipab-web-app:set-select-mode", enabled },
        "*",
      );
    }
  };

  const applySelections = (
    selections: readonly WebAppSelection[],
    notifyFrame: boolean,
  ) => {
    activeSelections = selections;
    selectionPanel.replaceChildren();
    if (selections.length > 0) {
      countBadge.textContent = String(selections.length);
      countBadge.hidden = false;
      clearBtn.hidden = false;
      clearBtn.title = `Clear (${String(selections.length)})`;
      selections.forEach((selection, index) => {
        const chip = doc.createElement("span");
        chip.className = "selection-chip";
        const label = doc.createElement("span");
        const preview =
          selection.text.length > 36
            ? `${selection.text.slice(0, 33)}...`
            : selection.text;
        label.textContent = preview
          ? `#${String(index + 1)} ${selection.selector} — "${preview}"`
          : `#${String(index + 1)} ${selection.selector}`;
        const removeBtn = doc.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "chip-remove";
        removeBtn.setAttribute("aria-label", `Remove #${String(index + 1)}`);
        removeBtn.textContent = "×";
        removeBtn.addEventListener("click", () => {
          const next = activeSelections.filter(
            (item) => item.id !== selection.id,
          );
          frame.contentWindow?.postMessage(
            { type: "ipab-web-app:remove-selection", id: selection.id },
            "*",
          );
          applySelections(next, false);
        });
        chip.append(label, removeBtn);
        selectionPanel.append(chip);
      });
      selectionPanel.hidden = false;
    } else {
      countBadge.textContent = "";
      countBadge.hidden = true;
      clearBtn.hidden = true;
      clearBtn.title = "Clear";
      selectionPanel.hidden = true;
      if (notifyFrame) {
        frame.contentWindow?.postMessage(
          { type: "ipab-web-app:clear-selection" },
          "*",
        );
      }
    }
    options.onSelectionsChange?.(activeSelections);
  };

  const renderPage = (pagePath: string) => {
    currentPage = pagePath;
    frame.title = model.descriptor.title;
    dock.setAttribute("data-page", pagePath);
    syncSelectMode(false, false);
    if (activeSelections.length > 0) {
      applySelections([], false);
    }
    frame.srcdoc = buildWebAppSrcdoc(model, pagePath);
  };

  anchorBtn.addEventListener("click", () => {
    if (moved) {
      moved = false;
      return;
    }
    syncSelectMode(!selectMode, true);
  });

  selectBtn.addEventListener("click", () => {
    syncSelectMode(!selectMode, true);
  });

  clearBtn.addEventListener("click", () => {
    syncSelectMode(false, true);
    applySelections([], true);
  });

  reloadBtn.addEventListener("click", () => {
    renderPage(currentPage);
  });

  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    const data: unknown = event.data;
    if (!data || typeof data !== "object" || !("type" in data)) return;

    if (
      data.type === "ipab-web-app:navigate" &&
      "path" in data &&
      typeof data.path === "string"
    ) {
      const target = model.assets.find(
        (asset) =>
          asset.path === data.path && asset.mimeType.startsWith("text/html"),
      );
      if (target) {
        renderPage(target.path);
      }
      return;
    }

    if (data.type === "ipab-web-app:select-mode" && "enabled" in data) {
      syncSelectMode(Boolean(data.enabled), false);
      return;
    }

    if (data.type === "ipab-web-app:selections" && "selections" in data) {
      const parsed = selectionsArraySchema.safeParse(data.selections);
      if (parsed.success) {
        applySelections(parsed.data, false);
      }
    }
  };

  win?.addEventListener("message", onMessage);
  shell.append(frame, dock);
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
      win?.removeEventListener("pointermove", onPointerMove);
      win?.removeEventListener("pointerup", endDrag);
      win?.removeEventListener("pointercancel", endDrag);
      win?.removeEventListener("resize", onResize);
      container.replaceChildren();
    },
  };
}

export const mountWebAppView: ViewerViewMount<WebAppModel, HTMLElement> = (
  container,
  runtime: ViewerViewRuntime<WebAppModel>,
) => {
  const mounted = mountWebApp(container, runtime.current.model, {
    onSelectionsChange(selections) {
      const params =
        selections.length > 0
          ? formatSelectionsModelContext(runtime.current.model, selections)
          : null;
      void runtime.scheduleModelContext(params).catch(() => {});
    },
  });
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
    void runtime.scheduleModelContext(null).catch(() => {});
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
