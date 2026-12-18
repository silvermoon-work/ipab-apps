# IPAB System Console (`@ipab/system-console`)

Unified IPAB System Console App Bundle covering Runtime & Sessions, Swarm & Hub
Connections, Storage & Retention Attribution, and Client Write Conflict
Diagnostics.

- **CAR delivery**: released separately as `app.console.car` from this
  repository; import it and configure `console.cid` before using the protected
  `builtin://console` alias.
- **Protected built-in name**: launch offline via `ipab exec builtin://console`
  or Daemon MCP
  `session_exec({ app: "builtin://console", openBrowser: false })`.
- **Singleton**: `ipab.yaml` declares `session: { singleton: true }`. The Daemon
  reuses the same App CID's active or detached exec session and coalesces
  concurrent starts; ordinary undeclared Apps continue to start independently.
- **Artifact version titles**: requires `@ipab/cli@0.1.1` or newer on the host
  to display the current content Bundle title for versioned Artifacts while
  retaining the outer Artifact CID for identity and history. Upgrading the
  Console Bundle alone does not update an older host.
- **Dual UI**: renders native MCP Apps UI inside Daemon `ui://ipab/session-host`
  and serves an independent loopback Web UI, sharing one typed query/close core.
- **Embedded context**: embedded MCP sessions share the Console's live parent
  view connection so child model context reaches the outer host.
- **Initial Swarm**: uses the configured CLI default, or `local` without a
  notice when no default is set. Invalid configured defaults still require
  selection.
- **Least privilege**: host verifies the exact packaged App CID before issuing a
  scoped capability grant; Daemon Bearer tokens are never exposed to the browser
  or ordinary Apps.
