# IPAB Template Viewer App

A private read-only IPAB MCP App built on `@ipab/viewer-sdk` for inspecting and
interactively previewing Project Template Content Bundles
(`urn:ipab:project-template.v1`, canonical type CID
`bafyreieosvcalrhqa3brr3zmxuoryztfmqez2y5ugb37kgrsamvq6n6v5u`).

## Capabilities

- **Template inspection**: displays bundle metadata (`title`, `description`,
  source CID), declared parameters, and the `project/` output tree.
- **Live Liquid preview**: fills declared parameters (`string`, `number`,
  `boolean`, `json`) in the browser and renders `.liquid` files in real time
  using the same restricted Liquid tag/filter allowlist as the IPAB CLI.
  Supports **Rendered**, **Source**, and **Split** views.
- **Copyable CLI command**: generates a shell-quoted `ipab template render`
  command in PowerShell or POSIX syntax reflecting the current parameter values.
- **Local folder preview**: open a local template directory via
  `ipab open <folder>` which snapshots the directory to a content CID and opens
  the MCP App View in the Daemon Browser Host or connected MCP Host.
- **Theme adaptation**: follows explicit MCP Host light/dark theme changes, with
  system color preference as the standalone viewer fallback.
- **Session state**: displays revision, dirty state, and confirmed CID. Built-in
  `load_bundle` replaces the preview in place and resets local parameter inputs
  and citations when the bundle changes.
- **Bidirectional citations**: `bootViewer` connects the read-only view;
  `mountViewerSelection` provides the draggable bottom-right Citations dock.
  Pick template overview/metadata, parameters, file-tree entries, or
  source/rendered preview blocks to share numbered `[1]`/`[2]` references with
  the Agent. The Agent can use built-in `set_citations` to highlight targets,
  open the panel, enable picking, and focus a citation. Stable
  `data-ipab-target` locators use `template:overview`, `template:metadata`,
  `parameter:<name>`, `directory:<path>`, `file:<outputPath>`,
  `preview:<outputPath>`, `source:<outputPath>`, and `rendered:<outputPath>`.
  `onFocusTarget` expands collapsed ancestor directories, selects the target
  file, and switches between `source` and `rendered` views before highlighting;
  `isTargetValid` preserves cross-view citations while pruning removed targets.
  Overlay/dock layers are 20/30, above the current non-sticky page headers.
- **Bidirectional view state (`get_view_state` / `set_view_state`)**: exposes
  non-dirty preview state (`inputs`, `selectedPath`, `viewMode`, `shell`,
  `targetDir`) bidirectionally between the UI and Agent without changing
  `revision`, `dirty`, or `confirmedCid`, and automatically resets on
  `load_bundle`.
- **Rendered export**: packages rendered output into an uncompressed `.zip`
  archive or single file for browser download. (When running inside IPAB's
  sandboxed iframe where browser downloads are restricted, use the copyable
  `ipab template render` command to materialize files on disk.)

It is read-only and never installs dependencies, writes to the filesystem, or
executes template code. Only `show_template` and `read_template` are custom
queries; session lifecycle, bundle loading, and citations are supplied by the
SDK. There are no write operators or save codec. Parameter changes affect only
local rendering.

## Validation

From the repository root (using the installed workspace dependencies):

```sh
pnpm --filter @ipab/template-viewer build
pnpm --filter @ipab/template-viewer typecheck
pnpm --filter @ipab/template-viewer test-ci
pnpm exec eslint bundles/template-viewer --max-warnings=0
pnpm exec prettier --check bundles/template-viewer
```

## Usage

From the repository root:

```powershell
pnpm build
node apps\cli\dist\main.js bundle build templates\node
node apps\cli\dist\main.js bundle import bundles\template-viewer\dist\app.car
```

Register the App for the canonical template type in a Swarm and open any
Template Bundle (by CID or local folder):

```powershell
node apps\cli\dist\main.js register set bafyreieosvcalrhqa3brr3zmxuoryztfmqez2y5ugb37kgrsamvq6n6v5u <viewer-app-cid> --swarm <url-or-alias>
node apps\cli\dist\main.js open <template-cid> --swarm <url-or-alias>
node apps\cli\dist\main.js open .\templates\node --swarm <url-or-alias>
```
