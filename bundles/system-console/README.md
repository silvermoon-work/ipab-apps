# IPAB System Console (`@ipab/system-console`)

Unified IPAB System Console App Bundle for `ipab-kernel` (ABI 1.0.0), covering
**Overview & Health**, **Content Explorer**, **Sessions & Logs**, and **Trust &
Roster**.

- **CAR delivery**: released separately as `app.console.car` from this
  repository.
- **Kernel-native runtime**: built on `@ipab/app-sdk` (`runApp`) and
  `@ipab/kernel-client` (`createKernelClient`) over the Kernel's MCP transport.
  No legacy `ipab.mcp` channel or standalone loopback HTTP server is used.
- **Read-only observability & Trust model**: all MCP tools are strictly
  read-only (overview, SSE events, content inspection, sessions/logs, and
  trust/roster queries). Execution authorization is governed by the IPAB 0.3.0
  L0 binary Trust / Untrust model (`ipab trust approve` / `ipab trust revoke`),
  not per-app manifest scope or endpoint declarations.
- **Live & resilient UI**: renders as an MCP Apps view (`ui://ipab/console`),
  combining SSE event tracking (`/v1/events`) with polling fallback and explicit
  availability banners when optional Kernel surfaces are not installed.
