import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const output = process.env.IPAB_BUILD_DIR;
if (!output) throw new Error("Run prepareApp to provide IPAB_BUILD_DIR.");
await build({
  entryPoints: ["src/server/main.ts"],
  outfile: join(output, "app.cjs"),
  platform: "node",
  format: "cjs",
  target: "node22.20",
  bundle: true,
});
const view = await build({
  entryPoints: ["src/web/main.ts"],
  platform: "browser",
  format: "esm",
  target: "es2022",
  bundle: true,
  minify: true,
  write: false,
});
const script = view.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const style = (await readFile("src/web/style.css", "utf8")).replace(
  /<\/style/gi,
  "<\\/style",
);
await mkdir(join(output, "mcp"), { recursive: true });
await writeFile(
  join(output, "mcp", "viewer.html"),
  `<!doctype html>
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
`,
);
