# IPAB Apps

Official IPAB App Bundles (`system-console`, `template-viewer`,
`webapp-viewer`), consuming published core `@ipab/*` packages from npm and
releasing content-addressed `.car` artifacts via GitHub Releases. The
`skills/ipab` skill lives in the core `silvermoon-work/ipab` repository.

## Official Bundles

- [System Console](bundles/system-console/README.md) (`@ipab/system-console` ->
  `app.console.car`)
- [Template Viewer](bundles/template-viewer/README.md) (`@ipab/template-viewer`
  -> `app.template-viewer.car`)
- [Web App Viewer](bundles/webapp-viewer/README.md) (`@ipab/webapp-viewer` ->
  `app.webapp-viewer.car`): runs YAML-described, Bundle-local static websites in
  an isolated MCP Apps view.

## Development

```sh
pnpm install
pnpm check
```

The core dependency baseline is `@ipab/*@0.1.1` for `app-protocol`, `bundle`,
`bundle-builder`, `cli`, and `ipfs-store`; SDK packages remain at `0.1.0`, with
`@ipab/viewer-sdk@0.2.1`. Versions are pinned in `pnpm-workspace.yaml`. Viewer
SDK queries capture a model snapshot in FIFO order, then execute outside the
write queue so slow queries do not block Agent-driven edits, saving, or closing.
Query handlers performing asynchronous I/O must forward `ctx.signal` to it.

## Releases

Push a tag matching `<target>@<version>` (for example
`system-console@0.1.0-rc.1`) to validate, build, inspect, and publish the `.car`
artifact and `release-manifest.json` via
`.github/workflows/release-bundle.yaml`. Manual `workflow_dispatch` runs in
dry-run mode.
