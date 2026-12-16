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
    { mimeType: string; encoding: "utf8" | "base64"; content: string }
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
  window.fetch = async function(input) {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input && typeof input.url === "string" ? input.url : "";
    const resolved = resolvePath(raw);
    if (!resolved) {
      throw new TypeError("External network requests are disabled in IPAB Web App.");
    }
    const entry = Object.prototype.hasOwnProperty.call(assets, resolved) ? assets[resolved] : null;
    if (!entry) {
      return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    return new Response(decodeBytes(entry), { status: 200, headers: { "content-type": entry.mimeType } });
  };
  document.addEventListener("click", (event) => {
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
