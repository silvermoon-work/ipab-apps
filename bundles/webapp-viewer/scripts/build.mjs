import { build } from "esbuild";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildEsmEntry,
  packAppBundleCar,
  writeBundleCar,
  writeMcpHtmlAsset,
} from "../../../scripts/lib/build-app-car.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const stagingDir = join(root, "dist", "prepared-app");
await rm(stagingDir, { recursive: true, force: true });
await mkdir(stagingDir, { recursive: true });

await buildEsmEntry({
  entryPoint: join(root, "src", "server", "main.ts"),
  outfile: join(stagingDir, "app.mjs"),
});

const view = await build({
  entryPoints: [join(root, "src", "web", "main.ts")],
  platform: "browser",
  format: "esm",
  target: "es2022",
  bundle: true,
  minify: true,
  write: false,
});
const script = view.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const style = (
  await readFile(join(root, "src", "web", "style.css"), "utf8")
).replace(/<\/style/gi, "<\\/style");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>IPAB Web App</title>
<style>${style}</style>
</head>
<body>
<div id="web-app"></div>
<script type="module">${script}</script>
</body>
</html>
`;

const assetDir = join(stagingDir, "resources", "mcp");
const uiMeta = await writeMcpHtmlAsset({
  html,
  htmlPath: join(assetDir, "viewer.html"),
  assetDir,
  title: "IPAB Web App",
});

const { cid: appCid } = await packAppBundleCar({
  stageDir: stagingDir,
  outCar: join(root, "dist", "app.car"),
  title: "IPAB Web App Viewer",
  description:
    "Isolated viewer for YAML-described Bundle-local static Web Apps.",
});

const { cid: demoCid } = await writeBundleCar(
  join(root, "content"),
  join(root, "dist", "demo.car"),
);

console.log(
  `Built webapp-viewer app.car (${appCid}, ui=${String(uiMeta.totalBytes)}B, chunked=${String(uiMeta.chunked)}) and demo.car (${demoCid})`,
);
