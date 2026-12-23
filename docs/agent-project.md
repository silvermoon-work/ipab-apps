# Project Guidelines

This repository hosts official IPAB App Bundles (`system-console`,
`template-viewer`, `webapp-viewer`), consuming published `@ipab/*` packages from
npm. The `skills/ipab` skill lives in the core `silvermoon-work/ipab`
repository.

- Do not reference `ipab` core source paths across repositories.
- All official bundles target `ipab-kernel` (ABI 1.0.0) via `@ipab/app-sdk`
  (`runApp`) and `@ipab/kernel-client` (`createKernelClient`) with explicit
  `ipab.yaml` capability grants (`kernel_scopes` / `kernel_endpoints`).
- Use `pnpm check` for daily static checks, builds, lint and unit/mock +
  `ipab-kernel` E2E tests, and `pnpm check-release` for full >=90% coverage
  verification.
- Official `.car` artifacts are released through
  `.github/workflows/release-bundle.yaml` using `<target>@<version>` tags.
