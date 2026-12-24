# Project Guidelines

This repository hosts official IPAB App Bundles (`system-console`,
`template-viewer`, `webapp-viewer`), consuming published `@ipab/*` packages from
npm. The `skills/ipab` skill lives in the core `silvermoon-work/ipab`
repository.

- Do not reference `ipab` core source paths across repositories.
- All official bundles target `ipab-kernel` (ABI 1.0.0) via `@ipab/app-sdk`
  (`runApp`) and `@ipab/kernel-client` (`createKernelClient`). App execution
  authorization is governed by the IPAB 0.3.0 L0 binary Trust / Untrust model
  (`ipab trust approve` / `ipab trust revoke`) rather than per-app manifest
  scope declarations.
- Use `pnpm check` for daily static checks, builds, lint and unit/mock +
  `ipab-kernel` E2E tests, and `pnpm check-release` for full >=90% coverage
  verification.
- Official `.car` artifacts are released through
  `.github/workflows/release-bundle.yaml` using `<target>@<version>` tags.
