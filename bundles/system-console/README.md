# IPAB System Console (`@ipab/system-console`)

Unified IPAB System Console App Bundle for `ipab-kernel` (ABI 1.0.0), covering
**Overview & Health**, **Content Explorer**, **Sessions & Logs**, and **Trust &
Roster**.

- **CAR delivery**: released separately as `app.console.car` from this
  repository.
- **Kernel-native runtime**: built on `@ipab/app-sdk` (`runApp`) and
  `@ipab/kernel-client` (`createKernelClient`) over the Kernel's MCP transport.
  No legacy `ipab.mcp` channel or standalone loopback HTTP server is used.
- **Explicit least-privilege grants**: `ipab.yaml` declares
  `kernel_scopes: [read]` and the exact `kernel_endpoints` allowlist required
  for overview, SSE events, content inspection, sessions/logs, and trust/roster
  queries. All operations are strictly read-only.
- **Singleton**: `ipab.yaml` declares `session: { singleton: true }` so the
  Kernel reuses the active Console session for the same App CID.
- **Live & resilient UI**: renders as an MCP Apps view (`ui://ipab/console`),
  combining SSE event tracking (`/v1/events`) with polling fallback and explicit
  availability banners when optional Kernel surfaces are not installed.
