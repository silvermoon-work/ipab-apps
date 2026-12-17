import type { WebAppAsset, WebAppModel } from "./model.js";

const SCHEME_OR_ROOT = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i;

export function resolveRelativePath(
  fromFile: string,
  rawRef: string,
): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed || SCHEME_OR_ROOT.test(trimmed)) return null;
  const clean = trimmed.split(/[?#]/, 1)[0] ?? "";
  if (!clean) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    return null;
  }

  const baseDir = fromFile.includes("/")
    ? fromFile.slice(0, fromFile.lastIndexOf("/")).split("/")
    : [];
  const stack = [...baseDir];
  for (const part of decoded.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    if (part.includes("\\")) return null;
    stack.push(part);
  }
  return stack.length > 0 ? stack.join("/") : null;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function assetToDataUri(asset: WebAppAsset): string {
  if (asset.encoding === "url") return asset.content;
  const mime = asset.mimeType.split(";", 1)[0]!.trim();
  const base64 =
    asset.encoding === "base64" ? asset.content : utf8ToBase64(asset.content);
  return `data:${mime};base64,${base64}`;
}

function resolveAssetPath(
  fromFile: string,
  rawRef: string,
  assets: ReadonlyMap<string, WebAppAsset>,
): WebAppAsset | undefined {
  const resolved = resolveRelativePath(fromFile, rawRef);
  return resolved ? assets.get(resolved) : undefined;
}

function rewriteCssUrls(
  css: string,
  cssPath: string,
  assets: ReadonlyMap<string, WebAppAsset>,
): string {
  return css.replace(
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
    (match, _quote: string, rawUrl: string) => {
      const asset = resolveAssetPath(cssPath, rawUrl, assets);
      return asset ? `url("${assetToDataUri(asset)}")` : match;
    },
  );
}

function readAttr(attrs: string, name: string): string {
  const match = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  ).exec(attrs);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
}

function escapeInlineTag(content: string, tagName: "script" | "style"): string {
  const pattern = new RegExp(`</${tagName}`, "gi");
  return content.replace(pattern, `<\\/${tagName}`);
}

function transformNamedSpecifiers(
  specifiers: string,
  mode: "import" | "export",
): string {
  return specifiers
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const asMatch = /^(\S+)\s+as\s+(\S+)$/.exec(part);
      if (!asMatch) return part;
      const [, left, right] = asMatch;
      return mode === "import" ? `${left!}: ${right!}` : `${right!}: ${left!}`;
    })
    .join(", ");
}

function transformModuleSource(
  source: string,
  modulePath: string,
  assets: ReadonlyMap<string, WebAppAsset>,
  visited: Map<string, string>,
): string {
  const deps: string[] = [];

  const registerDep = (rawSpec: string): string | null => {
    const resolved = resolveRelativePath(modulePath, rawSpec);
    if (!resolved) return null;
    const asset = assets.get(resolved);
    if (!asset || asset.encoding !== "utf8") return null;
    deps.push(resolved);
    return resolved;
  };

  let code = source;

  // export * from "./mod.js";
  code = code.replace(
    /^([ \t]*)export\s+\*\s+from\s+(['"])([^'"]+)\2\s*;?/gm,
    (match, indent: string, _q: string, spec: string) => {
      const resolved = registerDep(spec);
      if (!resolved) return match;
      return `${indent}Object.assign(__e, await __i(${JSON.stringify(resolved)}));`;
    },
  );

  // export { a, b as c } from "./mod.js";
  code = code.replace(
    /^([ \t]*)export\s*\{([^}]+)\}\s*from\s+(['"])([^'"]+)\3\s*;?/gm,
    (match, indent: string, specifiers: string, _q: string, spec: string) => {
      const resolved = registerDep(spec);
      if (!resolved) return match;
      const assignments = specifiers
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const asMatch = /^(\S+)\s+as\s+(\S+)$/.exec(part);
          if (asMatch) {
            return `__e[${JSON.stringify(asMatch[2]!)}] = __r[${JSON.stringify(asMatch[1]!)}];`;
          }
          return `__e[${JSON.stringify(part)}] = __r[${JSON.stringify(part)}];`;
        })
        .join(" ");
      return `${indent}{ const __r = await __i(${JSON.stringify(resolved)}); ${assignments} }`;
    },
  );

  // import defaultExport, { a, b as c } from "./mod.js";
  code = code.replace(
    /^([ \t]*)import\s+([A-Za-z_$][\w$]*)\s*,\s*\{([^}]+)\}\s*from\s+(['"])([^'"]+)\4\s*;?/gm,
    (
      match,
      indent: string,
      defName: string,
      named: string,
      _q: string,
      spec: string,
    ) => {
      const resolved = registerDep(spec);
      if (!resolved) return match;
      return `${indent}const { default: ${defName}, ${transformNamedSpecifiers(named, "import")} } = await __i(${JSON.stringify(resolved)});`;
    },
  );

  // import { a, b as c } from "./mod.js";
  code = code.replace(
    /^([ \t]*)import\s*\{([^}]+)\}\s*from\s+(['"])([^'"]+)\3\s*;?/gm,
    (match, indent: string, named: string, _q: string, spec: string) => {
      const resolved = registerDep(spec);
      if (!resolved) return match;
      return `${indent}const { ${transformNamedSpecifiers(named, "import")} } = await __i(${JSON.stringify(resolved)});`;
    },
  );

  // import * as ns from "./mod.js";
  code = code.replace(
    /^([ \t]*)import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])([^'"]+)\3\s*;?/gm,
    (match, indent: string, ns: string, _q: string, spec: string) => {
      const resolved = registerDep(spec);
      if (!resolved) return match;
      return `${indent}const ${ns} = await __i(${JSON.stringify(resolved)});`;
    },
  );

  // import def from "./mod.js";
  code = code.replace(
    /^([ \t]*)import\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])([^'"]+)\3\s*;?/gm,
    (match, indent: string, defName: string, _q: string, spec: string) => {
      const resolved = registerDep(spec);
      if (!resolved) return match;
      return `${indent}const { default: ${defName} } = await __i(${JSON.stringify(resolved)});`;
    },
  );

  // import "./side-effect.js";
  code = code.replace(
    /^([ \t]*)import\s+(['"])([^'"]+)\2\s*;?/gm,
    (match, indent: string, _q: string, spec: string) => {
      const resolved = registerDep(spec);
      if (!resolved) return match;
      return `${indent}await __i(${JSON.stringify(resolved)});`;
    },
  );

  const exportedNames: string[] = [];

  // export default ...
  code = code.replace(/^([ \t]*)export\s+default\s+/gm, "$1__e.default = ");

  // export async function name / export function name / export class name
  code = code.replace(
    /^([ \t]*)export\s+(async\s+function|function|class)\s+([A-Za-z_$][\w$]*)/gm,
    (_m, indent: string, decl: string, name: string) => {
      exportedNames.push(name);
      return `${indent}${decl} ${name}`;
    },
  );

  // export const/let/var name
  code = code.replace(
    /^([ \t]*)export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
    (_m, indent: string, kind: string, name: string) => {
      exportedNames.push(name);
      return `${indent}${kind} ${name}`;
    },
  );

  // export { a, b as c };
  code = code.replace(
    /^([ \t]*)export\s*\{([^}]+)\}\s*;?/gm,
    (_m, indent: string, specifiers: string) =>
      `${indent}Object.assign(__e, { ${transformNamedSpecifiers(specifiers, "export")} });`,
  );

  if (exportedNames.length > 0) {
    code += `\nObject.assign(__e, { ${exportedNames.join(", ")} });`;
  }

  visited.set(modulePath, code);
  for (const dep of deps) {
    if (!visited.has(dep)) {
      const depAsset = assets.get(dep);
      if (depAsset && depAsset.encoding === "utf8") {
        transformModuleSource(depAsset.content, dep, assets, visited);
      }
    }
  }
  return code;
}

function buildInlineModuleScript(
  entryPath: string,
  entryCode: string,
  assets: ReadonlyMap<string, WebAppAsset>,
): string {
  const modules = new Map<string, string>();
  transformModuleSource(entryCode, entryPath, assets, modules);

  const entries: string[] = [];
  for (const [path, body] of modules) {
    entries.push(
      `  ${JSON.stringify(path)}: async (__i, __e) => {\n${body}\n  }`,
    );
  }
  const bundleCode = [
    "const __m = {",
    entries.join(",\n"),
    "};",
    "const __c = Object.create(null);",
    "async function __i(p) {",
    "  if (Object.prototype.hasOwnProperty.call(__c, p)) return __c[p];",
    "  const fn = __m[p];",
    "  if (!fn) throw new Error('Missing bundle module: ' + p);",
    "  const __e = {};",
    "  __c[p] = __e;",
    "  await fn(__i, __e);",
    "  return __e;",
    "}",
    `await __i(${JSON.stringify(entryPath)});`,
  ].join("\n");
  return `<script type="module">\n${escapeInlineTag(bundleCode, "script")}\n</script>`;
}

function buildBootstrapScript(
  pagePath: string,
  assets: readonly WebAppAsset[],
): string {
  const manifest: Record<
    string,
    { mimeType: string; encoding: "utf8" | "base64" | "url"; content: string }
  > = {};
  for (const asset of assets) {
    manifest[asset.path] = {
      mimeType: asset.mimeType,
      encoding: asset.encoding,
      content: asset.content,
    };
  }
  const payload = JSON.stringify({ pagePath, assets: manifest }).replace(
    /</g,
    "\\u003c",
  );
  const runtime = `(() => {
  const { pagePath, assets } = ${payload};
  const nativeFetch = window.fetch.bind(window);
  const schemeRe = /^(?:[a-z][a-z0-9+.-]*:|\\/\\/|\\/|#)/i;
  function resolvePath(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || schemeRe.test(trimmed)) return null;
    const clean = trimmed.split(/[?#]/, 1)[0] || "";
    if (!clean) return null;
    let decoded;
    try { decoded = decodeURIComponent(clean); } catch { return null; }
    const base = pagePath.includes("/") ? pagePath.slice(0, pagePath.lastIndexOf("/")).split("/") : [];
    const stack = [...base];
    for (const part of decoded.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") { if (!stack.length) return null; stack.pop(); continue; }
      if (part.includes("\\\\")) return null;
      stack.push(part);
    }
    return stack.length ? stack.join("/") : null;
  }
  function decodeBytes(entry) {
    if (entry.encoding === "utf8") return new TextEncoder().encode(entry.content);
    const bin = atob(entry.content);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  window.fetch = async function(input, init) {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input && typeof input.url === "string" ? input.url : "";
    const resolved = resolvePath(raw);
    if (!resolved) {
      throw new TypeError("External network requests are disabled in IPAB Web App.");
    }
    const entry = Object.prototype.hasOwnProperty.call(assets, resolved) ? assets[resolved] : null;
    if (!entry) {
      return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    if (entry.encoding === "url") {
      return nativeFetch(entry.content, init);
    }
    return new Response(decodeBytes(entry), { status: 200, headers: { "content-type": entry.mimeType } });
  };
  document.addEventListener("click", (event) => {
    if (selectMode) return;
    const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!target) return;
    const href = target.getAttribute("href") || "";
    const resolved = resolvePath(href);
    if (!resolved) return;
    const entry = Object.prototype.hasOwnProperty.call(assets, resolved) ? assets[resolved] : null;
    if (entry && entry.mimeType.startsWith("text/html")) {
      event.preventDefault();
      window.parent.postMessage({ type: "ipab-web-app:navigate", path: resolved }, "*");
    }
  });

  let selectMode = false;
  let selectionSeq = 0;
  let hoverLayer = null;
  let hoverMargin = null;
  let hoverPadding = null;
  let hoverContent = null;
  let hoverTooltip = null;
  let pinnedContainer = null;
  let contextMenu = null;
  const pinned = [];

  function mountRoot() {
    return document.body || document.documentElement;
  }

  function isOverlayNode(node) {
    return node instanceof Element && node.closest("[data-ipab-overlay]") !== null;
  }

  function ensureHoverLayer() {
    if (hoverLayer) return hoverLayer;
    hoverLayer = document.createElement("div");
    hoverLayer.setAttribute("data-ipab-overlay", "1");
    hoverLayer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483645;display:none;";
    hoverMargin = document.createElement("div");
    hoverMargin.style.cssText = "position:fixed;pointer-events:none;background:rgba(246,178,107,0.35);box-sizing:border-box;";
    hoverPadding = document.createElement("div");
    hoverPadding.style.cssText = "position:fixed;pointer-events:none;background:rgba(147,196,125,0.35);box-sizing:border-box;";
    hoverContent = document.createElement("div");
    hoverContent.style.cssText = "position:fixed;pointer-events:none;background:rgba(111,168,220,0.4);border:1.5px solid #2563eb;box-sizing:border-box;";
    hoverTooltip = document.createElement("div");
    hoverTooltip.style.cssText = "position:fixed;pointer-events:none;background:#1e293b;color:#f8fafc;font:11px/1.4 ui-monospace,Consolas,monospace;padding:3px 7px;border-radius:4px;box-shadow:0 4px 12px rgba(0,0,0,0.28);white-space:nowrap;max-width:320px;overflow:hidden;text-overflow:ellipsis;";
    hoverLayer.append(hoverMargin, hoverPadding, hoverContent, hoverTooltip);
    mountRoot().appendChild(hoverLayer);
    return hoverLayer;
  }

  function hideHover() {
    if (hoverLayer) hoverLayer.style.display = "none";
  }

  function ensurePinnedContainer() {
    if (pinnedContainer) return pinnedContainer;
    pinnedContainer = document.createElement("div");
    pinnedContainer.setAttribute("data-ipab-overlay", "1");
    pinnedContainer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483644;";
    mountRoot().appendChild(pinnedContainer);
    return pinnedContainer;
  }

  function hideMenu() {
    if (contextMenu) contextMenu.style.display = "none";
    if (!selectMode) hideHover();
  }

  function buildSelector(el) {
    const parts = [];
    let current = el;
    for (let depth = 0; current && current.nodeType === 1 && depth < 4; depth++) {
      const tag = current.tagName.toLowerCase();
      if (current.id && /^[A-Za-z_][\\w-]*$/.test(current.id)) {
        parts.unshift(tag + "#" + current.id);
        break;
      }
      const classes = typeof current.className === "string"
        ? current.className.trim().split(/\\s+/).filter((c) => /^[A-Za-z_][\\w-]*$/.test(c)).slice(0, 2)
        : [];
      let seg = tag + (classes.length ? "." + classes.join(".") : "");
      if (current.parentElement) {
        const siblings = Array.from(current.parentElement.children).filter((s) => s.tagName === current.tagName);
        if (siblings.length > 1) seg += ":nth-of-type(" + String(siblings.indexOf(current) + 1) + ")";
      }
      parts.unshift(seg);
      if (tag === "body" || tag === "html") break;
      current = current.parentElement;
    }
    return (parts.join(" > ") || el.tagName.toLowerCase()).slice(0, 512);
  }

  function px(val) {
    const n = parseFloat(val);
    return Number.isFinite(n) ? n : 0;
  }

  function paintHover(el) {
    ensureHoverLayer();
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const mt = px(cs.marginTop), mr = px(cs.marginRight), mb = px(cs.marginBottom), ml = px(cs.marginLeft);
    const bt = px(cs.borderTopWidth), br = px(cs.borderRightWidth), bb = px(cs.borderBottomWidth), bl = px(cs.borderLeftWidth);
    const pt = px(cs.paddingTop), pr = px(cs.paddingRight), pb = px(cs.paddingBottom), pl = px(cs.paddingLeft);

    hoverLayer.style.display = "block";
    hoverMargin.style.left = (r.left - ml) + "px";
    hoverMargin.style.top = (r.top - mt) + "px";
    hoverMargin.style.width = Math.max(0, r.width + ml + mr) + "px";
    hoverMargin.style.height = Math.max(0, r.height + mt + mb) + "px";

    hoverPadding.style.left = (r.left + bl) + "px";
    hoverPadding.style.top = (r.top + bt) + "px";
    hoverPadding.style.width = Math.max(0, r.width - bl - br) + "px";
    hoverPadding.style.height = Math.max(0, r.height - bt - bb) + "px";

    hoverContent.style.left = (r.left + bl + pl) + "px";
    hoverContent.style.top = (r.top + bt + pt) + "px";
    hoverContent.style.width = Math.max(0, r.width - bl - br - pl - pr) + "px";
    hoverContent.style.height = Math.max(0, r.height - bt - bb - pt - pb) + "px";

    hoverTooltip.textContent = buildSelector(el) + "  " + Math.round(r.width) + " × " + Math.round(r.height);
    const tipTop = r.top > 28 ? r.top - 26 : Math.min(window.innerHeight - 26, r.bottom + 6);
    hoverTooltip.style.left = Math.max(6, Math.min(window.innerWidth - 200, r.left)) + "px";
    hoverTooltip.style.top = Math.max(4, tipTop) + "px";
  }

  function makeOverlayBtn(symbol, title, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("data-ipab-overlay", "1");
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.textContent = symbol;
    btn.style.cssText = "border:0;background:transparent;color:#e2e8f0;font:600 11px/1 ui-monospace,Consolas,monospace;padding:2px 4px;border-radius:999px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;";
    btn.addEventListener("mouseenter", () => { btn.style.background = "rgba(255,255,255,0.18)"; btn.style.color = "#fff"; });
    btn.addEventListener("mouseleave", () => { btn.style.background = "transparent"; btn.style.color = "#e2e8f0"; });
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onClick(btn);
    });
    return btn;
  }

  function renderPinned() {
    const host = ensurePinnedContainer();
    host.replaceChildren();
    pinned.forEach((item, index) => {
      if (!item.el || !item.el.isConnected) return;
      const r = item.el.getBoundingClientRect();
      const refNum = typeof item.ref === "number" && item.ref > 0 ? item.ref : index + 1;
      const num = "[" + String(refNum) + "]";
      const pillTop = Math.max(4, r.top > 24 ? r.top - 22 : r.top + 2);
      const pillLeft = Math.max(4, Math.min(window.innerWidth - 96, r.left));

      if (!item.collapsed) {
        const box = document.createElement("div");
        box.setAttribute("data-ipab-overlay", "1");
        const focused = item.focused === true;
        box.style.cssText = focused
          ? "position:fixed;pointer-events:none;border:2.5px solid #f59e0b;background:rgba(245,158,11,0.18);border-radius:4px;box-sizing:border-box;box-shadow:0 0 0 3px rgba(245,158,11,0.28);"
          : "position:fixed;pointer-events:none;border:2px solid #0ea5e9;background:rgba(14,165,233,0.12);border-radius:4px;box-sizing:border-box;";
        box.style.left = r.left + "px";
        box.style.top = r.top + "px";
        box.style.width = r.width + "px";
        box.style.height = r.height + "px";
        host.appendChild(box);
      }

      const pill = document.createElement("div");
      pill.setAttribute("data-ipab-overlay", "1");
      pill.style.cssText = "position:fixed;pointer-events:auto;display:inline-flex;align-items:center;gap:2px;padding:1px 4px 1px 6px;border-radius:999px;background:rgba(15,23,42,0.94);color:#f8fafc;border:1px solid rgba(56,189,248,0.65);box-shadow:0 3px 10px rgba(2,6,23,0.42);font:600 10px/1.4 ui-monospace,Consolas,monospace;white-space:nowrap;z-index:2147483646;";
      pill.style.left = pillLeft + "px";
      pill.style.top = pillTop + "px";

      const labelBtn = document.createElement("button");
      labelBtn.type = "button";
      labelBtn.setAttribute("data-ipab-overlay", "1");
      labelBtn.textContent = num;
      labelBtn.title = item.collapsed ? "Expand " + num : "Collapse " + num;
      labelBtn.style.cssText = "border:0;background:transparent;color:#38bdf8;font:700 10px/1.4 ui-monospace,Consolas,monospace;padding:1px 3px;cursor:pointer;";
      labelBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        item.collapsed = !item.collapsed;
        renderPinned();
      });

      const collapseBtn = makeOverlayBtn(
        item.collapsed ? "+" : "−",
        item.collapsed ? "Expand highlight" : "Collapse to bubble",
        () => {
          item.collapsed = !item.collapsed;
          renderPinned();
        },
      );

      const removeBtn = makeOverlayBtn("×", "Remove " + num, () => {
        const idx = pinned.indexOf(item);
        if (idx >= 0) {
          pinned.splice(idx, 1);
          syncPinnedToParent();
        }
      });

      pill.append(labelBtn, collapseBtn, removeBtn);
      host.appendChild(pill);
    });
  }

  function summarizeElement(el, id, kind, customText) {
    const r = el.getBoundingClientRect();
    const selector = buildSelector(el);
    const rawText = (customText !== undefined ? customText : (el.innerText || el.textContent || "")).replace(/\\s+/g, " ").trim();
    const html = (el.outerHTML || "").replace(/data:[^"'\\s)]+/gi, "data:...").replace(/\\s+/g, " ").trim();
    const locator = kind === "text" ? pagePath + "#" + selector + "@text:" + id : pagePath + "#" + selector;
    return {
      id,
      locator,
      kind,
      pagePath,
      selector,
      tag: el.tagName.toLowerCase().slice(0, 64),
      text: rawText.slice(0, 400),
      htmlExcerpt: html.slice(0, 1000),
      rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(Math.max(0, r.width)), height: Math.round(Math.max(0, r.height)) },
    };
  }

  function syncPinnedToParent() {
    renderPinned();
    window.parent.postMessage({
      type: "ipab-web-app:selections",
      selections: pinned.map((item) => item.data),
    }, "*");
  }

  function findElementBySelector(selector) {
    if (typeof selector !== "string" || !selector.trim()) return null;
    try {
      const el = document.querySelector(selector);
      return el instanceof Element && !isOverlayNode(el) ? el : null;
    } catch {
      return null;
    }
  }

  let focusTimer = null;
  function applySyncedCitations(citations) {
    const prevByLocator = new Map();
    for (const item of pinned) {
      if (item.data && item.data.locator) prevByLocator.set(item.data.locator, item);
    }
    const nextPinned = [];
    for (const entry of citations) {
      if (!entry || typeof entry !== "object") continue;
      const locator = typeof entry.locator === "string" ? entry.locator : "";
      const selector = typeof entry.selector === "string" ? entry.selector : "";
      const ref = typeof entry.ref === "number" ? entry.ref : nextPinned.length + 1;
      const existing = prevByLocator.get(locator);
      if (existing && existing.el && existing.el.isConnected) {
        existing.ref = ref;
        nextPinned.push(existing);
        continue;
      }
      const el = findElementBySelector(selector);
      if (!el) continue;
      const id = "cit-" + String(++selectionSeq);
      const data = summarizeElement(el, id, "element");
      data.locator = locator || data.locator;
      nextPinned.push({ id, ref, kind: "element", el, collapsed: false, focused: false, data });
    }
    pinned.length = 0;
    pinned.push(...nextPinned);
    renderPinned();
  }

  function focusCitation(locator, selector, scroll) {
    const existing = pinned.find((item) => item.data && item.data.locator === locator && item.el && item.el.isConnected);
    const el = existing ? existing.el : findElementBySelector(selector);
    if (!el) return;
    if (scroll !== false && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    for (const item of pinned) item.focused = false;
    if (existing) {
      existing.collapsed = false;
      existing.focused = true;
      renderPinned();
      if (focusTimer) clearTimeout(focusTimer);
      focusTimer = setTimeout(() => {
        existing.focused = false;
        renderPinned();
      }, 1800);
    } else {
      paintHover(el);
      if (focusTimer) clearTimeout(focusTimer);
      focusTimer = setTimeout(() => {
        if (!selectMode) hideHover();
      }, 1800);
    }
  }

  function toggleElementSelection(el) {
    const existingIdx = pinned.findIndex((item) => item.kind === "element" && item.el === el);
    if (existingIdx >= 0) {
      pinned.splice(existingIdx, 1);
    } else {
      const id = "sel-" + String(++selectionSeq);
      pinned.push({ id, kind: "element", el, collapsed: false, data: summarizeElement(el, id, "element") });
    }
    syncPinnedToParent();
  }

  function addTextSelection(el, text) {
    const id = "sel-" + String(++selectionSeq);
    pinned.push({ id, kind: "text", el, collapsed: false, data: summarizeElement(el, id, "text", text) });
    syncPinnedToParent();
  }

  function showContextMenu(x, y, targetEl) {
    if (!contextMenu) {
      contextMenu = document.createElement("div");
      contextMenu.setAttribute("data-ipab-overlay", "1");
      contextMenu.style.cssText = "position:fixed;z-index:2147483647;background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:4px;min-width:170px;box-shadow:0 8px 24px rgba(0,0,0,0.32);font:13px/1.4 'Segoe UI',sans-serif;";
      mountRoot().appendChild(contextMenu);
    }
    contextMenu.replaceChildren();
    const isSelected = pinned.some((item) => item.kind === "element" && item.el === targetEl);
    const items = [
      {
        label: isSelected ? "Remove block" : "Select block",
        run: () => { toggleElementSelection(targetEl); },
      },
      {
        label: selectMode ? "Stop Inspect" : "Inspect blocks",
        run: () => {
          setSelectMode(!selectMode);
          window.parent.postMessage({ type: "ipab-web-app:select-mode", enabled: selectMode }, "*");
        },
      },
    ];
    if (pinned.length > 0) {
      items.push({
        label: "Clear all (" + String(pinned.length) + ")",
        run: () => {
          pinned.length = 0;
          syncPinnedToParent();
        },
      });
    }
    for (const entry of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-ipab-overlay", "1");
      btn.textContent = entry.label;
      btn.style.cssText = "display:block;width:100%;text-align:left;background:transparent;color:inherit;border:0;border-radius:4px;padding:6px 10px;cursor:pointer;font:inherit;";
      btn.addEventListener("mouseenter", () => { btn.style.background = "#1e293b"; });
      btn.addEventListener("mouseleave", () => { btn.style.background = "transparent"; });
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        hideMenu();
        entry.run();
      });
      contextMenu.appendChild(btn);
    }
    contextMenu.style.display = "block";
    contextMenu.style.left = Math.max(6, Math.min(window.innerWidth - 180, x)) + "px";
    contextMenu.style.top = Math.max(6, Math.min(window.innerHeight - 120, y)) + "px";
  }

  function setSelectMode(enabled) {
    selectMode = Boolean(enabled);
    if (document.documentElement) document.documentElement.style.cursor = selectMode ? "crosshair" : "";
    if (!selectMode) hideHover();
  }

  document.addEventListener("mousemove", (event) => {
    if (!selectMode || !(event.target instanceof Element) || isOverlayNode(event.target)) return;
    paintHover(event.target);
  }, true);

  document.addEventListener("click", (event) => {
    if (!isOverlayNode(event.target)) hideMenu();
    if (!selectMode || !(event.target instanceof Element) || isOverlayNode(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    toggleElementSelection(event.target);
  }, true);

  document.addEventListener("contextmenu", (event) => {
    if (!(event.target instanceof Element) || isOverlayNode(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    paintHover(event.target);
    showContextMenu(event.clientX, event.clientY, event.target);
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hideMenu();
      if (selectMode) {
        setSelectMode(false);
        window.parent.postMessage({ type: "ipab-web-app:select-mode", enabled: false }, "*");
      }
    }
  }, true);

  document.addEventListener("mouseup", (event) => {
    if (selectMode || event.button !== 0 || isOverlayNode(event.target)) return;
    const sel = window.getSelection();
    const text = sel ? sel.toString().replace(/\\s+/g, " ").trim() : "";
    if (!text) return;
    const anchor = sel && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
    if (!(anchor instanceof Element) || isOverlayNode(anchor)) return;
    addTextSelection(anchor, text);
  });

  window.addEventListener("scroll", () => {
    hideMenu();
    renderPinned();
  }, true);
  window.addEventListener("resize", renderPinned);
  window.addEventListener("blur", () => {
    hideMenu();
    hideHover();
  });
  document.addEventListener("mouseleave", hideHover);
  window.addEventListener("mouseout", (event) => {
    if (!event.relatedTarget) hideHover();
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "ipab-web-app:set-select-mode") {
      setSelectMode(Boolean(msg.enabled));
    } else if (msg.type === "ipab-web-app:hide-hover") {
      hideHover();
    } else if (msg.type === "ipab-web-app:remove-selection" && typeof msg.id === "string") {
      const idx = pinned.findIndex((item) => item.id === msg.id);
      if (idx >= 0) {
        pinned.splice(idx, 1);
        syncPinnedToParent();
      }
    } else if (msg.type === "ipab-web-app:clear-selection") {
      pinned.length = 0;
      hideHover();
      hideMenu();
      renderPinned();
      window.getSelection()?.removeAllRanges();
    } else if (msg.type === "ipab-web-app:sync-citations" && Array.isArray(msg.citations)) {
      applySyncedCitations(msg.citations);
    } else if (msg.type === "ipab-web-app:focus-citation") {
      focusCitation(
        typeof msg.locator === "string" ? msg.locator : "",
        typeof msg.selector === "string" ? msg.selector : "",
        msg.scroll !== false,
      );
    }
  });
})();`;
  return `<script>${escapeInlineTag(runtime, "script")}</script>`;
}

export function buildWebAppSrcdoc(
  model: WebAppModel,
  pagePath: string = model.descriptor.entry,
): string {
  const assetMap = new Map<string, WebAppAsset>(
    model.assets.map((asset) => [asset.path, asset]),
  );
  const page = assetMap.get(pagePath);
  if (
    !page ||
    page.encoding !== "utf8" ||
    !page.mimeType.startsWith("text/html")
  ) {
    throw new Error(`Web App HTML page not found: ${pagePath}`);
  }

  let html = page.content;

  // 1. Inline <link rel="stylesheet" href="...">
  html = html.replace(/<link\b([^>]*?)>/gi, (match, attrs: string) => {
    const rel = readAttr(attrs, "rel").toLowerCase();
    const href = readAttr(attrs, "href");
    const resolved = href ? resolveRelativePath(pagePath, href) : null;
    const asset = resolved ? assetMap.get(resolved) : undefined;
    if (!asset) return match;
    if (rel === "stylesheet" && asset.encoding === "utf8") {
      const rewritten = rewriteCssUrls(asset.content, resolved!, assetMap);
      return `<style>\n${escapeInlineTag(rewritten, "style")}\n</style>`;
    }
    if (rel.includes("icon")) {
      return match.replace(href, assetToDataUri(asset));
    }
    return match;
  });

  // 2. Rewrite url(...) inside inline <style> tags
  html = html.replace(
    /<style\b([^>]*)>([\s\S]*?)<\/style>/gi,
    (_m, attrs: string, css: string) =>
      `<style${attrs}>${escapeInlineTag(rewriteCssUrls(css, pagePath, assetMap), "style")}</style>`,
  );

  // 3. Rewrite relative src="..." on media/image elements
  html = html.replace(
    /<(img|source|audio|video)\b([^>]*?)>/gi,
    (match, tag: string, attrs: string) => {
      const src = readAttr(attrs, "src");
      const asset = src ? resolveAssetPath(pagePath, src, assetMap) : undefined;
      return asset
        ? `<${tag}${attrs.replace(src, assetToDataUri(asset))}>`
        : match;
    },
  );

  // 4. Inline classic and module <script> tags
  let inlineModuleIndex = 0;
  html = html.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    (match, attrs: string, inlineBody: string) => {
      const scriptType = readAttr(attrs, "type").toLowerCase();
      const src = readAttr(attrs, "src");
      if (src) {
        const resolved = resolveRelativePath(pagePath, src);
        const asset = resolved ? assetMap.get(resolved) : undefined;
        if (!asset || asset.encoding !== "utf8") return match;
        return scriptType === "module"
          ? buildInlineModuleScript(resolved!, asset.content, assetMap)
          : `<script>\n${escapeInlineTag(asset.content, "script")}\n</script>`;
      }
      return scriptType === "module"
        ? buildInlineModuleScript(
            `${pagePath}#inline-${String(inlineModuleIndex++)}`,
            inlineBody,
            assetMap,
          )
        : match;
    },
  );

  // 5. Inject bootstrap script into <head> (or at start of document)
  const bootstrap = buildBootstrapScript(pagePath, model.assets);
  if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(
      /<head\b[^>]*>/i,
      (headTag) => `${headTag}\n${bootstrap}`,
    );
  } else {
    html = `${bootstrap}\n${html}`;
  }

  return html;
}
