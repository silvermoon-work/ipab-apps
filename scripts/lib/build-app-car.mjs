import { encodeBundleCar, memoryTree } from "@ipab/bundle-builder";
import { build as esbuild } from "esbuild";
import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

export const DEFAULT_CHUNK_RAW_BYTES = 24 * 1024;
export const DEFAULT_INLINE_HTML_LIMIT_BYTES = 56 * 1024;

function yamlScalar(value) {
  return JSON.stringify(String(value));
}

export async function buildEsmEntry({ entryPoint, outfile, cwd }) {
  await mkdir(path.dirname(outfile), { recursive: true });
  await esbuild({
    absWorkingDir: cwd,
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22.15",
    sourcemap: false,
    banner: {
      js: 'import { createRequire as __ipabCreateRequire } from "node:module"; const require = __ipabCreateRequire(import.meta.url);',
    },
  });
}

function renderChunkBootstrapHtml({ title, toolName, count, totalBytes }) {
  const safeTitle = String(title)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const safeTool = JSON.stringify(toolName);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle}</title>
    <style>
      html, body { margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; background: #fff; color: #111827; }
      #ipab-boot { padding: 16px; font-size: 13px; color: #4b5563; }
      #ipab-boot.error { color: #b91c1c; }
    </style>
  </head>
  <body>
    <div id="ipab-boot">Loading ${safeTitle}…</div>
    <script>
      (function () {
        var TOOL = ${safeTool};
        var COUNT = ${String(count)};
        var TOTAL = ${String(totalBytes)};
        var status = document.getElementById("ipab-boot");
        var pending = new Map();
        var seq = 0;

        function setError(message) {
          if (status) {
            status.className = "error";
            status.textContent = "Failed to load UI: " + message;
          }
        }

        function onMessage(event) {
          if (event.source !== window.parent) return;
          var data = event.data;
          if (!data || data.jsonrpc !== "2.0") return;
          var id = data.id;
          if (typeof id !== "string" || !pending.has(id)) return;
          var entry = pending.get(id);
          pending.delete(id);
          if (data.error) {
            entry.reject(new Error(data.error.message || "JSON-RPC error"));
          } else {
            entry.resolve(data.result);
          }
        }

        function send(method, params) {
          var id = "ipab-boot-" + String(++seq);
          return new Promise(function (resolve, reject) {
            pending.set(id, { resolve: resolve, reject: reject });
            window.parent.postMessage({ jsonrpc: "2.0", id: id, method: method, params: params }, "*");
          });
        }

        function decodeBase64(b64) {
          var bin = atob(b64);
          var out = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i += 1) {
            out[i] = bin.charCodeAt(i);
          }
          return out;
        }

        window.addEventListener("message", onMessage);

        (async function boot() {
          try {
            await send("ui/initialize", {
              protocolVersion: "2026-01-26",
              appInfo: { name: "ipab-ui-bootstrap", version: "1.0.0" },
              appCapabilities: {}
            });
            window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*");

            var chunks = [];
            var received = 0;
            for (var part = 0; part < COUNT; part += 1) {
              var res = await send("tools/call", { name: TOOL, arguments: { part: part } });
              var payload = res && res.structuredContent ? res.structuredContent : null;
              if (!payload || typeof payload.dataBase64 !== "string") {
                throw new Error("Invalid UI chunk payload for part " + String(part));
              }
              var bytes = decodeBase64(payload.dataBase64);
              chunks.push(bytes);
              received += bytes.byteLength;
            }
            if (received !== TOTAL) {
              throw new Error("UI byte length mismatch");
            }
            var combined = new Uint8Array(TOTAL);
            var offset = 0;
            for (var j = 0; j < chunks.length; j += 1) {
              combined.set(chunks[j], offset);
              offset += chunks[j].byteLength;
            }
            window.removeEventListener("message", onMessage);
            var html = new TextDecoder("utf-8").decode(combined);
            document.open();
            document.write(html);
            document.close();
          } catch (err) {
            window.removeEventListener("message", onMessage);
            setError(err instanceof Error ? err.message : String(err));
          }
        })();
      })();
    </script>
  </body>
</html>
`;
}

export async function writeMcpHtmlAsset({
  html,
  htmlPath,
  assetDir,
  title,
  toolName = "ui_asset_chunk",
  chunkRawBytes = DEFAULT_CHUNK_RAW_BYTES,
  inlineLimitBytes = DEFAULT_INLINE_HTML_LIMIT_BYTES,
}) {
  await mkdir(path.dirname(htmlPath), { recursive: true });
  await mkdir(assetDir, { recursive: true });
  const rawBytes = Buffer.from(html, "utf8");

  if (rawBytes.byteLength <= inlineLimitBytes) {
    await writeFile(htmlPath, rawBytes);
    await writeFile(
      path.join(assetDir, "ui-manifest.json"),
      JSON.stringify(
        {
          chunked: false,
          count: 0,
          totalBytes: rawBytes.byteLength,
          chunkRawBytes,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    return { chunked: false, count: 0, totalBytes: rawBytes.byteLength };
  }

  const count = Math.ceil(rawBytes.byteLength / chunkRawBytes);
  for (let part = 0; part < count; part += 1) {
    const start = part * chunkRawBytes;
    const slice = rawBytes.subarray(
      start,
      Math.min(start + chunkRawBytes, rawBytes.byteLength),
    );
    await writeFile(
      path.join(assetDir, `ui-chunk-${String(part)}.b64`),
      slice.toString("base64"),
      "utf8",
    );
  }
  await writeFile(
    path.join(assetDir, "ui-manifest.json"),
    JSON.stringify(
      {
        chunked: true,
        count,
        totalBytes: rawBytes.byteLength,
        chunkRawBytes,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  const bootstrapHtml = renderChunkBootstrapHtml({
    title,
    toolName,
    count,
    totalBytes: rawBytes.byteLength,
  });
  await writeFile(htmlPath, bootstrapHtml, "utf8");
  return {
    chunked: true,
    count,
    totalBytes: rawBytes.byteLength,
    bootstrapBytes: Buffer.byteLength(bootstrapHtml, "utf8"),
  };
}

const UNIXFS_CHUNK_BYTES = 262_144;
const RAW_CODEC = 0x55;
const DAG_PB_CODEC = 0x70;
const SHA256_MULTIHASH_CODE = 0x12;

function encodeVarint(value) {
  let n = BigInt(value);
  const out = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return Buffer.from(out);
}

function encodePbBytes(fieldNumber, bytes) {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  return Buffer.concat([tag, encodeVarint(bytes.length), bytes]);
}

function encodePbVarint(fieldNumber, value) {
  const tag = encodeVarint((fieldNumber << 3) | 0);
  return Buffer.concat([tag, encodeVarint(value)]);
}

function makeCidV1Bytes(codec, blockBytes) {
  const digest = createHash("sha256").update(blockBytes).digest();
  return Buffer.concat([
    encodeVarint(1),
    encodeVarint(codec),
    encodeVarint(SHA256_MULTIHASH_CODE),
    encodeVarint(digest.length),
    digest,
  ]);
}

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function formatCidV1Base32(cidBytes) {
  let bits = 0;
  let value = 0;
  let out = "b";
  for (const byte of cidBytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function encodePbLink({ hash, name, tsize }) {
  const nameBytes = Buffer.from(name, "utf8");
  return Buffer.concat([
    encodePbBytes(1, hash),
    encodePbBytes(2, nameBytes),
    encodePbVarint(3, tsize),
  ]);
}

function encodeDagPbNode(dataBytes, links) {
  const parts = [];
  for (const link of links) {
    parts.push(encodePbBytes(2, encodePbLink(link)));
  }
  parts.push(encodePbBytes(1, dataBytes));
  return Buffer.concat(parts);
}

function encodeCborCarHeader(rootCidBytes) {
  // CBOR map(2): { "roots": [ tag(42, bytes(0x00 || rootCidBytes)) ], "version": 1 }
  const taggedCid = Buffer.concat([Buffer.from([0x00]), rootCidBytes]);
  const cborBytes = (buf) => {
    if (buf.length < 24)
      return Buffer.concat([Buffer.from([0x40 + buf.length]), buf]);
    if (buf.length < 256)
      return Buffer.concat([Buffer.from([0x58, buf.length]), buf]);
    return Buffer.concat([
      Buffer.from([0x59, buf.length >> 8, buf.length & 0xff]),
      buf,
    ]);
  };
  const cborText = (str) => {
    const buf = Buffer.from(str, "utf8");
    return Buffer.concat([Buffer.from([0x60 + buf.length]), buf]);
  };
  return Buffer.concat([
    Buffer.from([0xa2]),
    cborText("roots"),
    Buffer.from([0x81, 0xd8, 42]),
    cborBytes(taggedCid),
    cborText("version"),
    Buffer.from([0x01]),
  ]);
}

function encodeUnixFsCarFromFiles(filesMap) {
  const blocks = new Map();
  const putBlock = (codec, bytes) => {
    const cidBytes = makeCidV1Bytes(codec, bytes);
    const key = formatCidV1Base32(cidBytes);
    if (!blocks.has(key)) {
      blocks.set(key, { cidBytes, bytes });
    }
    return { cidBytes, key, blockSize: bytes.length };
  };

  // Build nested directory tree from relative POSIX paths.
  const rootDir = { dirs: new Map(), files: new Map() };
  for (const [relPath, bytes] of filesMap.entries()) {
    const parts = relPath.split("/");
    let node = rootDir;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!node.dirs.has(seg)) {
        node.dirs.set(seg, { dirs: new Map(), files: new Map() });
      }
      node = node.dirs.get(seg);
    }
    node.files.set(parts[parts.length - 1], Buffer.from(bytes));
  }

  const encodeFile = (fileBytes) => {
    if (fileBytes.length === 0) {
      const unixfsData = Buffer.concat([
        encodePbVarint(1, 2),
        encodePbVarint(3, 0),
      ]);
      const pbNode = encodeDagPbNode(unixfsData, []);
      const { cidBytes, blockSize } = putBlock(DAG_PB_CODEC, pbNode);
      return { cidBytes, cumulativeSize: blockSize };
    }
    const links = [];
    const blockSizes = [];
    let childrenCumulative = 0;
    for (
      let offset = 0;
      offset < fileBytes.length;
      offset += UNIXFS_CHUNK_BYTES
    ) {
      const chunk = fileBytes.subarray(
        offset,
        Math.min(offset + UNIXFS_CHUNK_BYTES, fileBytes.length),
      );
      const { cidBytes } = putBlock(RAW_CODEC, chunk);
      links.push({ hash: cidBytes, name: "", tsize: chunk.length });
      blockSizes.push(chunk.length);
      childrenCumulative += chunk.length;
    }
    const dataParts = [
      encodePbVarint(1, 2),
      encodePbVarint(3, fileBytes.length),
    ];
    for (const size of blockSizes) {
      dataParts.push(encodePbVarint(4, size));
    }
    const pbNode = encodeDagPbNode(Buffer.concat(dataParts), links);
    const { cidBytes, blockSize } = putBlock(DAG_PB_CODEC, pbNode);
    return { cidBytes, cumulativeSize: blockSize + childrenCumulative };
  };

  const encodeDir = (dirNode) => {
    const entries = [];
    for (const [name, childDir] of dirNode.dirs.entries()) {
      entries.push({ name, encoded: encodeDir(childDir) });
    }
    for (const [name, fileBytes] of dirNode.files.entries()) {
      entries.push({ name, encoded: encodeFile(fileBytes) });
    }
    entries.sort((a, b) =>
      Buffer.compare(Buffer.from(a.name, "utf8"), Buffer.from(b.name, "utf8")),
    );
    const links = entries.map(({ name, encoded }) => ({
      hash: encoded.cidBytes,
      name,
      tsize: encoded.cumulativeSize,
    }));
    const childrenCumulative = entries.reduce(
      (sum, item) => sum + item.encoded.cumulativeSize,
      0,
    );
    const unixfsDirData = encodePbVarint(1, 1);
    const pbNode = encodeDagPbNode(unixfsDirData, links);
    const { cidBytes, blockSize } = putBlock(DAG_PB_CODEC, pbNode);
    return { cidBytes, cumulativeSize: blockSize + childrenCumulative };
  };

  const root = encodeDir(rootDir);
  const header = encodeCborCarHeader(root.cidBytes);
  const parts = [encodeVarint(header.length), header];
  for (const { cidBytes, bytes } of blocks.values()) {
    const sectionLen = cidBytes.length + bytes.length;
    parts.push(encodeVarint(sectionLen), cidBytes, bytes);
  }
  const carBuffer = Buffer.concat(parts);
  return { cid: formatCidV1Base32(root.cidBytes), carBuffer };
}

export async function readDirectoryFiles(rootDir) {
  const files = new Map();
  async function walk(currentDir, prefix) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        files.set(rel, new Uint8Array(await readFile(full)));
      }
    }
  }
  await walk(rootDir, "");
  return files;
}

export async function readDirectoryTree(rootDir) {
  return memoryTree(await readDirectoryFiles(rootDir));
}

export async function writeBundleCar(sourceDir, outCar) {
  await mkdir(path.dirname(outCar), { recursive: true });
  const tempCar = `${outCar}.tmp-${String(process.pid)}`;
  const files = await readDirectoryFiles(sourceDir);
  // Validate manifest, type, and schema via @ipab/bundle-builder before packing.
  const encoded = await encodeBundleCar(memoryTree(files));
  try {
    let drainedBytes = 0;
    for await (const chunk of encoded.stream) {
      drainedBytes += chunk.byteLength;
    }
    if (drainedBytes < 0) {
      throw new Error("Unexpected negative CAR byte count");
    }
  } finally {
    await encoded.close();
  }
  const { cid, carBuffer } = encodeUnixFsCarFromFiles(files);
  await writeFile(tempCar, carBuffer);
  await rm(outCar, { force: true });
  await rename(tempCar, outCar);
  return { cid, bytes: carBuffer.byteLength };
}

export async function packAppBundleCar({
  stageDir,
  outCar,
  title,
  description,
  entry = "app.mjs",
}) {
  const bundleYaml = [
    `title: ${yamlScalar(title)}`,
    `description: ${yamlScalar(description)}`,
    `entry: ${yamlScalar(entry)}`,
    `type: ${yamlScalar("type.yaml")}`,
    "",
  ].join("\n");
  const bundleTypeYaml = `contentType: ${yamlScalar("text/javascript")}\n`;

  await writeFile(path.join(stageDir, ".bundle.yaml"), bundleYaml, "utf8");
  await writeFile(path.join(stageDir, "type.yaml"), bundleTypeYaml, "utf8");

  return writeBundleCar(stageDir, outCar);
}
