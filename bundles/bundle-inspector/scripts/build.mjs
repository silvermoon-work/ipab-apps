import { build as buildEsbuild } from "esbuild";
import { mkdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildEsmEntry,
  packAppBundleCar,
  writeMcpHtmlAsset,
} from "../../../scripts/lib/build-app-car.mjs";
import { writeSystemAppManifest } from "../../../scripts/lib/system-app-manifest.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const stagingDir = join(root, "dist", "prepared-app");
await rm(stagingDir, { recursive: true, force: true });
await mkdir(stagingDir, { recursive: true });

const require = createRequire(import.meta.url);
const reactAlias = {
  react: dirname(require.resolve("react/package.json")),
  "react-dom": dirname(require.resolve("react-dom/package.json")),
};

await buildEsmEntry({
  entryPoint: join(root, "src", "server", "main.ts"),
  outfile: join(stagingDir, "app.mjs"),
});

const mcpBundle = await buildEsbuild({
  entryPoints: [join(root, "src", "web", "mcp-view.tsx")],
  platform: "browser",
  format: "iife",
  target: "es2022",
  bundle: true,
  minify: true,
  write: false,
  alias: reactAlias,
});
const scriptCode = mcpBundle.outputFiles[0].text.replace(
  /<\/script/gi,
  "<\\/script",
);
const styleCss = (
  await readFile(join(root, "src", "web", "style.css"), "utf8")
).replace(/<\/style/gi, "<\\/style");

const mcpHtml = [
  "<!doctype html>",
  '<html lang="en">',
  "  <head>",
  '    <meta charset="UTF-8" />',
  '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
  "    <title>IPAB Bundle Inspector</title>",
  `    <style>${styleCss}</style>`,
  "  </head>",
  "  <body>",
  '    <div id="inspector"></div>',
  `    <script>${scriptCode}</script>`,
  "  </body>",
  "</html>",
  "",
].join("\n");

const assetDir = join(stagingDir, "resources", "mcp");
const uiMeta = await writeMcpHtmlAsset({
  html: mcpHtml,
  htmlPath: join(assetDir, "inspector.html"),
  assetDir,
  title: "IPAB Bundle Inspector",
});

const pkg = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
await writeSystemAppManifest(stagingDir, {
  format: 1,
  name: "bundle-inspector",
  version: pkg.version,
  kernelAbi: "^1.0.0",
  bindings: [{ kind: "fallback" }],
});

const { cid: appCid } = await packAppBundleCar({
  stageDir: stagingDir,
  outCar: join(root, "dist", "app.car"),
  title: "IPAB Bundle Inspector",
  description:
    "Read-only fallback inspector for IPAB Bundles, UnixFS directories, files, and raw IPLD blocks.",
});

console.log(
  `Built bundle-inspector app.car (${appCid}, ui=${String(uiMeta.totalBytes)}B, chunked=${String(uiMeta.chunked)})`,
);
