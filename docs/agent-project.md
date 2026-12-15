# Project Guidelines

This repository hosts official IPAB App Bundles and the IPAB Skill, consuming
published `@ipab/*` packages from npm.

- Do not reference `ipab` core source paths across repositories.
- Use `pnpm check` for daily static checks, builds, lint and unit/mock tests.
- Official `.car` artifacts are released through
  `.github/workflows/release-bundle.yaml` using `<target>@<version>` tags.
