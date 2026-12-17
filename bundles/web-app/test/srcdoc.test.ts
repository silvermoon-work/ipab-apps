import { describe, expect, it } from "vitest";
import { webAppAssetSchema, type WebAppModel } from "../src/shared/model.js";
import {
  assetToDataUri,
  buildWebAppSrcdoc,
  resolveRelativePath,
} from "../src/shared/srcdoc.js";

const BASE_MODEL: WebAppModel = {
  bundleCid: "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
  descriptor: {
    version: 1,
    title: "Field counter",
    entry: "web/index.html",
  },
  assets: [
    {
      path: "web/index.html",
      mimeType: "text/html; charset=utf-8",
      encoding: "utf8",
      content: [
        "<!doctype html>",
        "<html>",
        "<head>",
        '<link rel="stylesheet" href="./assets/style.css">',
        '<link rel="icon" href="./assets/marker.svg">',
        '<script type="module" src="./assets/main.js"></script>',
        "</head>",
        "<body>",
        '<img src="./assets/marker.svg">',
        '<a href="./pages/about.html">About</a>',
        "</body>",
        "</html>",
      ].join("\n"),
      sizeBytes: 240,
    },
    {
      path: "web/assets/style.css",
      mimeType: "text/css; charset=utf-8",
      encoding: "utf8",
      content:
        'body { background: url("./marker.svg"); } /* </style> escaped */',
      sizeBytes: 64,
    },
    {
      path: "web/assets/marker.svg",
      mimeType: "image/svg+xml",
      encoding: "utf8",
      content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      sizeBytes: 45,
    },
    {
      path: "web/assets/math.js",
      mimeType: "text/javascript; charset=utf-8",
      encoding: "utf8",
      content: [
        "export function increment(v) { return v + 1; }",
        "export const step = 1;",
        "export default 42;",
      ].join("\n"),
      sizeBytes: 80,
    },
    {
      path: "web/assets/reexport.js",
      mimeType: "text/javascript; charset=utf-8",
      encoding: "utf8",
      content: [
        'export { increment as addOne } from "./math.js";',
        'export * from "./math.js";',
      ].join("\n"),
      sizeBytes: 76,
    },
    {
      path: "web/assets/main.js",
      mimeType: "text/javascript; charset=utf-8",
      encoding: "utf8",
      content: [
        'import def, { addOne } from "./reexport.js";',
        'import * as ns from "./math.js";',
        'import "./side.js";',
        "console.log(def, addOne(1), ns.step);",
      ].join("\n"),
      sizeBytes: 120,
    },
    {
      path: "web/assets/side.js",
      mimeType: "text/javascript; charset=utf-8",
      encoding: "utf8",
      content: "const x = 1;\nexport { x as sideValue }; // </script>",
      sizeBytes: 50,
    },
    {
      path: "web/assets/data.json",
      mimeType: "application/json; charset=utf-8",
      encoding: "utf8",
      content: '{"ok":true}',
      sizeBytes: 11,
    },
    {
      path: "web/assets/pixel.png",
      mimeType: "image/png",
      encoding: "base64",
      content: "AAEC",
      sizeBytes: 3,
    },
    {
      path: "web/pages/about.html",
      mimeType: "text/html; charset=utf-8",
      encoding: "utf8",
      content: '<h1>About</h1><script src="../assets/classic.js"></script>',
      sizeBytes: 60,
    },
    {
      path: "web/assets/classic.js",
      mimeType: "text/javascript; charset=utf-8",
      encoding: "utf8",
      content: "window.__classic = true;",
      sizeBytes: 24,
    },
  ],
  totalBytes: 773,
};

describe("Web App srcdoc compiler", { tags: ["unit"] }, () => {
  it("resolves safe relative paths and rejects schemes, roots, and traversal", () => {
    expect(
      resolveRelativePath("web/index.html", "./assets/main.js?v=1#x"),
    ).toBe("web/assets/main.js");
    expect(resolveRelativePath("web/pages/about.html", "../index.html")).toBe(
      "web/index.html",
    );
    expect(resolveRelativePath("index.html", "a%20b.png")).toBe("a b.png");
    for (const bad of [
      "",
      "https://example.com/a.js",
      "//example.com/a.js",
      "/abs.js",
      "#section",
      "mailto:a@b.com",
      "../../outside.html",
      "%ZZ",
      "a\\b.js",
    ]) {
      expect(resolveRelativePath("web/index.html", bad)).toBeNull();
    }
  });

  it("inlines CSS, data URIs, nested ES modules, classic scripts, and bootstrap runtime", () => {
    const html = buildWebAppSrcdoc(BASE_MODEL, "web/index.html");
    expect(html).toContain("<style>");
    expect(html).toContain("<\\/style>");
    expect(html).toContain("data:image/svg+xml;base64,");
    expect(html).toContain('"web/assets/main.js"');
    expect(html).toContain('"web/assets/reexport.js"');
    expect(html).toContain('"web/assets/math.js"');
    expect(html).toContain('"web/assets/side.js"');
    expect(html).toContain("<\\/script>");
    expect(html).toContain("ipab-web-app:navigate");
    expect(html).toContain("External network requests are disabled");

    const about = buildWebAppSrcdoc(BASE_MODEL, "web/pages/about.html");
    expect(about).toContain("window.__classic = true;");
    expect(about).toContain("<h1>About</h1>");

    expect(
      assetToDataUri(
        BASE_MODEL.assets.find((a) => a.path === "web/assets/pixel.png")!,
      ),
    ).toBe("data:image/png;base64,AAEC");

    const streamUrl = `http://127.0.0.1:45678/ui/s/${"b".repeat(48)}/a/${"a".repeat(32)}/web/media/clip.mp4`;
    const urlAsset = webAppAssetSchema.parse({
      path: "web/media/clip.mp4",
      mimeType: "video/mp4",
      encoding: "url",
      content: streamUrl,
      sizeBytes: 0,
    });
    expect(assetToDataUri(urlAsset)).toBe(streamUrl);
    expect(() =>
      webAppAssetSchema.parse({
        path: "web/media/clip.mp4",
        mimeType: "video/mp4",
        encoding: "url",
        content: "https://example.com/clip.mp4",
        sizeBytes: 0,
      }),
    ).toThrow(/loopback ipab\.static/);

    const streamedHtml = buildWebAppSrcdoc(
      {
        ...BASE_MODEL,
        assets: [
          ...BASE_MODEL.assets,
          urlAsset,
          {
            path: "web/video.html",
            mimeType: "text/html; charset=utf-8",
            encoding: "utf8",
            content: '<video src="./media/clip.mp4" controls></video>',
            sizeBytes: 42,
          },
        ],
      },
      "web/video.html",
    );
    expect(streamedHtml).toContain(`src="${streamUrl}"`);
    expect(streamedHtml).toContain("nativeFetch(entry.content, init)");
  });

  it("handles inline module scripts, inline style url rewriting, and missing pages", () => {
    const model: WebAppModel = {
      ...BASE_MODEL,
      assets: [
        ...BASE_MODEL.assets,
        {
          path: "web/inline.html",
          mimeType: "text/html; charset=utf-8",
          encoding: "utf8",
          content: [
            '<link rel="canonical" href="./assets/marker.svg">',
            '<link rel="stylesheet" href="https://example.com/remote.css">',
            '<style>a{background:url("./assets/pixel.png");color:url("https://example.com/a.png")}</style>',
            '<img src="https://example.com/a.png">',
            '<script src="https://example.com/remote.js"></script>',
            "<script>window.__inlineClassic = 1;</script>",
            '<script type="module">',
            'import d from "./assets/math.js";',
            'import { increment as inc } from "./assets/math.js";',
            'import "https://example.com/ext.js";',
            'import extDef from "https://example.com/ext.js";',
            'import * as extNs from "https://example.com/ext.js";',
            'import extD, { a } from "https://example.com/ext.js";',
            'import { b } from "https://example.com/ext.js";',
            'export * from "https://example.com/ext.js";',
            'export { c } from "https://example.com/ext.js";',
            'export { step } from "./assets/math.js";',
            "console.log(d, inc(1));",
            "</script>",
          ].join("\n"),
          sizeBytes: 300,
        },
      ],
    };
    const rendered = buildWebAppSrcdoc(model, "web/inline.html");
    expect(rendered).toContain("data:image/png;base64,AAEC");
    expect(rendered).toContain('"web/assets/math.js"');
    expect(rendered).toContain("window.__inlineClassic = 1;");
    expect(rendered).toContain('href="https://example.com/remote.css"');
    expect(rendered).toContain('src="https://example.com/remote.js"');
    expect(buildWebAppSrcdoc(model)).toContain(">About</a>");
    expect(() => buildWebAppSrcdoc(model, "web/missing.html")).toThrow(
      /not found/,
    );
  });
});
