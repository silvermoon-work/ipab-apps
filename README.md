# IPAB Apps

Official IPAB App Bundles and Skills, consuming published core `@ipab/*`
packages from npm and releasing content-addressed `.car` artifacts via GitHub
Releases.

## Official Bundles & Skills

- [System Console](bundles/system-console/README.md) (`@ipab/system-console` ->
  `app.console.car`)
- [Open Note](bundles/open-note/README.md) (`@ipab/open-note` ->
  `app.open-note.car`)
- [Template Viewer](bundles/template-viewer/README.md) (`@ipab/template-viewer`
  -> `app.template-viewer.car`)
- [IPAB Skill](skills/ipab/SKILL.md) (`skill-ipab` -> `skill.ipab.car`)

## Development

```sh
pnpm install
pnpm check
```

To build the `skills/ipab` CAR locally:

```sh
pnpm build-skill
```

## Releases

Push a tag matching `<target>@<version>` (for example
`system-console@0.1.0-rc.1` or `skill-ipab@0.1.0-rc.1`) to validate, build,
inspect, and publish the `.car` artifact and `release-manifest.json` via
`.github/workflows/release-bundle.yaml`. Manual `workflow_dispatch` runs in
dry-run mode.
