# Project Guidelines

This repository hosts official IPAB App Bundles (`system-console`, `open-note`,
`template-viewer`, `web-app`), consuming published `@ipab/*` packages from npm.
The `skills/ipab` skill lives in the core `silvermoon-work/ipab` repository.

- Do not reference `ipab` core source paths across repositories.
- Use `pnpm check` for daily static checks, builds, lint and unit/mock tests.
- Official `.car` artifacts are released through
  `.github/workflows/release-bundle.yaml` using `<target>@<version>` tags.
