# Web App (`@ipab/web-app`)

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
pnpm --filter @ipab/web-app build
pnpm exec ipab bundle import .\bundles\web-app\dist\app.car
pnpm exec ipab bundle import .\bundles\web-app\dist\demo.car
```

Use the CIDs returned by those imports:

```powershell
pnpm exec ipab exec APP_CID DEMO_CID
```

To make `open` route this exact content type to the container, explicitly
register it in the chosen Swarm:

```powershell
pnpm exec ipab bundle inspect .\bundles\web-app\dist\demo.car --json
pnpm exec ipab binding set TYPE_CID APP_CID --swarm URL_OR_ALIAS
pnpm exec ipab open DEMO_CID --swarm URL_OR_ALIAS
```

Build produces `dist/app.car`, `dist/app.source.car`, and `dist/demo.car`. It
does not register, import, publish or pin anything in your normal Store. Release
target `web-app@VERSION` delivers `app.web-app.car`; no npm package publication
is involved.

## Runtime and isolation

- Built purely on `@ipab/open-sdk/viewer` and `@ipab/open-sdk/viewer/view` over
  the zero-port `ipab.mcp` channel. Requires no core CLI/Daemon changes and
  opens no listening ports.
- Relative CSS, images, fonts, media, classic scripts, and static ES modules are
  resolved from the immutable Bundle and rendered into an isolated
  `sandbox="allow-scripts allow-forms"` `iframe` via `srcdoc` (opaque origin,
  never `allow-same-origin`).
- A lightweight in-frame bootstrap routes relative `fetch()` calls to Bundle
  assets and forwards relative HTML link clicks to the container for page
  navigation. External network requests, arbitrary URLs, and host IPAB APIs are
  not exposed to the author page.
- **Draggable floating glyph toolbar & inline selection overlays**: the page
  fills the entire viewport while controls stay collapsed in a draggable
  floating HUD glyph button (reflecting normal vs. active Inspect state plus a
  selection count badge). Hovering expands glyph controls (**Inspect**,
  **Resend**, **Clear**, **Reload**). Each selected block renders an inline
  overlay pill (`#1`, `#2`, ...) with direct **Resend (`↻`)**, **Collapse to
  bubble (`−`/`+`)**, and **Remove (`×`)** actions—collapsing hides the
  highlight box so nested elements inside can still be selected cleanly. All
  selected blocks sync as independent context items to the Agent via MCP Apps
  `scheduleModelContext` (one bubble per selection, prefixed with `#1`, `#2`,
  ...).
- Supported assets: HTML/HTM, JS/MJS, CSS, JSON, TXT, SVG, PNG, JPEG, GIF, WebP,
  AVIF, ICO, WOFF/WOFF2, TTF/OTF, MP3/WAV/OGG and MP4/WebM. Control files and
  unknown suffixes are excluded.
- **Progressive `ipab.static` streaming (`assets` mode)**: when running on an
  IPAB host that supports the `ipab.static` channel, non-code assets (images,
  audio, video, fonts, JSON, text) are registered once with the Daemon and
  streamed directly via loopback `/ui/s/<token>/a/<mountId>/...` with HTTP
  `Range` (`206 Partial Content`) support—no Base64 inflation and no 256 KiB /
  640 KiB cap on media files. HTML, CSS, and JS remain inlined so Inspect
  overlays and multi-bubble selection keep working seamlessly. On older hosts
  without `ipab.static` (such as `@ipab/cli@0.1.0-rc.25`), the container
  automatically falls back to inline `data:` URIs.
- Limits (inline code & fallback mode): descriptor 64 KiB, each inlined file 256
  KiB, total inlined files 640 KiB, at most 256 static files (within the 1 MiB
  `ipab.mcp` frame budget). Oversized inlined content is rejected rather than
  truncated.
- Read-only Viewer tools are `show_web_app`, `read_descriptor`, `session_state`,
  and `close`. Closing submits the original Content CID without modifying the
  Bundle.

The page can run browser JavaScript, but this is not a general-purpose secure
code execution service: only open content you intend to run. Content never
receives persistence or write-back rights.

## Validation

```powershell
pnpm --filter @ipab/web-app typecheck
pnpm --filter @ipab/web-app test-ci
pnpm --filter @ipab/web-app test-coverage
pnpm check
```
