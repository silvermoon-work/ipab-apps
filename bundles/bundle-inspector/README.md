# `@ipab/bundle-inspector`

Read-only fallback IPAB App Bundle for inspecting any IPAB content target:

- Content Bundles (`.bundle.yaml` + `type.yaml`, including corrupt-manifest
  diagnostics)
- Ordinary UnixFS directories
- Standalone UnixFS files
- Raw IPLD blocks

## Tools

All tools are strictly read-only (`readOnlyHint: true`) and pinned to the
instance's opened root CID:

- `inspect_root` — Return root kind, CID, bundle metadata, and manifest
  diagnostics.
- `list_children(path, cursor, limit)` — Paginated directory listing (up to 100
  entries per page).
- `read_slice(path, offset, length)` — Bounded streaming slice reader (up to 16
  KiB per call).
- `ui_asset_chunk(part)` — Chunked MCP UI asset loader (app-only).

For a named file opened via the fallback binding, `ipab open` passes the
basename as `--ipab-target-name=NAME` alongside the target CID. Older launchers
can supply `--target-name=NAME` explicitly. The name is display metadata for
`inspect_root` and preview format selection; reads still address the root CID.
CID-only launches have no automatic filename metadata.

## Manifest

`resources/system-app.json` declares `bindings: [{ "kind": "fallback" }]` so
`ipab open` routes any target without a specific schema binding to
`bundle-inspector` in read-only mode.
