# Web App Viewer (`@ipab/webapp-viewer`)

A read-only MCP App container for static frontend applications. A Content
Bundle's manifest points to a YAML descriptor; the descriptor points to an HTML
file in that same Bundle. The container runs no author-provided Node code, build
commands, install hooks or backend.

## Content format

```text
.bundle.yaml
.bundle-type.json
app.yaml
web/
  index.html
  assets/
  pages/
```

`.bundle.yaml`:

```yaml
title: My Web App
entry: app.yaml
type: .bundle-type.json
```

Copy the exact [Web App type](content/.bundle-type.json) into the Content
Bundle. Type matching uses its complete CID, not the YAML MIME type or
structural similarity.

`app.yaml`:

```yaml
version: 1
title: My Web App
entry: web/index.html
```

`entry` is a safe **Bundle-root-relative** `.html` / `.htm` file path, even when
the descriptor is in a subdirectory. Unknown descriptor fields, remote URLs,
absolute paths, traversal and missing HTML entries are errors.

Use ordinary relative URLs for modules, styles, images, fonts, JSON data and
HTML page links. Nested ES module imports, CSS `url(...)`, and local `fetch`
work without rewriting source files. Query strings and fragments work;
root-absolute URLs and `<base>` overrides do not. Prebuild framework projects
for relative paths before bundling. There is no SPA history fallback.

The [demo](content/) includes a counter, nested module import, stylesheet, SVG
image, fetched JSON and a second page. Reload resets its in-memory state.

## Build and open

From the repository root, using the configured Node and pnpm:

```powershell
pnpm --filter @ipab/webapp-viewer build
pnpm exec ipab bundle import .\bundles\webapp-viewer\dist\app.car
pnpm exec ipab bundle import .\bundles\webapp-viewer\dist\demo.car
```

Use the CIDs returned by those imports:

```powershell
pnpm exec ipab exec APP_CID DEMO_CID
```

To make `open` route this exact content type to the container, explicitly
register it in the chosen Swarm:

```powershell
pnpm exec ipab bundle inspect .\bundles\webapp-viewer\dist\demo.car --json
pnpm exec ipab binding set TYPE_CID APP_CID --swarm URL_OR_ALIAS
pnpm exec ipab open DEMO_CID --swarm URL_OR_ALIAS
```

Build produces `dist/app.car`, `dist/app.source.car`, and `dist/demo.car`. It
does not register, import, publish or pin anything in your normal Store. Release
target `webapp-viewer@VERSION` delivers `app.webapp-viewer.car`; no npm package
publication is involved.

## Runtime and isolation

- Built purely on `@ipab/viewer-sdk` and `@ipab/viewer-sdk/view` over the
  zero-port `ipab.mcp` channel. Requires no core CLI/Daemon changes and opens no
  listening ports.
- Relative CSS, images, fonts, media, classic scripts, and static ES modules are
  resolved from the immutable Bundle and rendered into an isolated
  `sandbox="allow-scripts allow-forms"` `iframe` via `srcdoc` (opaque origin,
  never `allow-same-origin`).
- A lightweight in-frame bootstrap routes relative `fetch()` calls to Bundle
  assets and forwards relative HTML link clicks to the container for page
  navigation. External network requests, arbitrary URLs, and host IPAB APIs are
  not exposed to the author page.
- `bootViewer({ appInfo, container, mount })` starts the read-only view. A
  sticky header displays the title, current page, Revision, Dirty/Clean and
  Confirmed CID, with a concise **Reload** control. Citation-only and metadata
  updates preserve the running iframe; loading another Bundle resets to its
  entry.
- `mountViewerSelection` (`strategy: { type: "custom" }`) supplies the
  bottom-right Citations dock and `[1]`, `[2]` references, synchronized
  bidirectionally with the sandboxed iframe picker over `postMessage` without
  weakening iframe isolation (`sandbox="allow-scripts allow-forms"`). Humans can
  pick arbitrary elements, right-click blocks, or highlight text inside the Web
  App page; Agent `set_citations` directives highlight, expand the panel, enable
  picking, and focus (or cross-page navigate to) elements inside the iframe
  using `<pagePath>#<selector>` or CSS selectors. Overlays (z-index 20) and dock
  (30) sit above the sticky header (10); unmount disposes the controller.
- Supported assets: HTML/HTM, JS/MJS, CSS, JSON, TXT, SVG, PNG, JPEG, GIF, WebP,
  AVIF, ICO, WOFF/WOFF2, TTF/OTF, MP3/WAV/OGG and MP4/WebM. Control files and
  unknown suffixes are excluded.
- **Progressive `ipab.static` streaming (`assets` mode)**: when running on an
  IPAB host that supports the `ipab.static` channel, non-code assets (images,
  audio, video, fonts, JSON, text) are registered once with the Daemon and
  streamed directly via loopback `/ui/s/<token>/a/<mountId>/...` with HTTP
  `Range` (`206 Partial Content`) support—no Base64 inflation and no 256 KiB /
  640 KiB cap on media files. HTML, CSS, and JS remain inlined. On older hosts
  without `ipab.static` (such as `@ipab/cli@0.1.0-rc.25`), the container
  automatically falls back to inline `data:` URIs.
- Limits (inline code & fallback mode): descriptor 64 KiB, each inlined file 256
  KiB, total inlined files 640 KiB, at most 256 static files (within the 1 MiB
  `ipab.mcp` frame budget). Oversized inlined content is rejected rather than
  truncated.
- Read-only queries are `show_web_app` and `read_descriptor`. The SDK provides
  `load_bundle`, `set_citations`, `get_view_state`, `set_view_state` (syncing
  the active `currentPage` HTML path without dirtying the Bundle),
  `session_state`, `close` and `session_suspend`; there are no write operators
  or save codec. Closing submits the currently confirmed Content CID without
  modifying the Bundle.

The page can run browser JavaScript, but this is not a general-purpose secure
code execution service: only open content you intend to run. Content never
receives persistence or write-back rights.

## Validation

```powershell
pnpm --filter @ipab/webapp-viewer typecheck
pnpm --filter @ipab/webapp-viewer test-ci
pnpm --filter @ipab/webapp-viewer test-coverage
pnpm check
```
