# Open Note: read-only Markdown Viewer with Agent editing

Private application, not an npm release. `@ipab/viewer-sdk` provides one
`defineViewer` definition (`noteViewer`) and a zero-port
`runViewer({ viewer: noteViewer })` lifecycle over `openChannel("ipab.mcp")`.

Two exact Bundle types load into the same validated `{title,text}` model: v1
`{title,text}` and v2 `{version:2,title,body:{text}}`. Type matching uses
complete type CIDs. Saving preserves the input format and unrelated files.
Codecs use `readViewerFile` with a 1 MiB entry limit, strict UTF-8 decoding,
validation and cancellation. Saves enforce the same byte limit. If the Bundle
declares `manifest.preview`, `createCardPreviewPatch` updates that card's title
and short description at the declared path; otherwise only the entry changes.

## Read-only View and citations

`src/mcp-view.ts` uses `bootViewer({ appInfo, container, mount, ... })`. It
renders the full title and Markdown blocks plus `revision`, `dirty` and
`confirmedCid` from the authoritative session snapshot. There are no editable
inputs, local draft, write calls or Save button. All application copy is
English. Session termination leaves a read-only snapshot.

Each title/body block has `data-ipab-target`, `data-ipab-label`,
`data-ipab-kind` and `data-ipab-excerpt`, sharing the locators returned by
`show_note`. Content is inserted as text, never executable HTML.
`mountViewerSelection` uses the DOM strategy rooted at the blocks container. Its
bottom-right dock (z-index 30) and overlays (20) sit above the sticky header
(10). The View renders before the selection subscriber runs, calls `syncDom()`
after updates, and disposes both subscriptions and selection UI on unmount.

Human picking produces numbered references (`[1]`, `[2]`) synchronized to Agent
context. Agent `set_citations` directives can replace/clear citations, expand
the panel, enable picking, and focus/scroll to a locator or reference number.
Same-Bundle revisions retain surviving locators; switching Bundles clears stale
citations through the SDK.

## MCP interface

The SDK registers these tools; application code does not override them:

| Tool                             | Visibility     | Effect                                                                                    |
| -------------------------------- | -------------- | ----------------------------------------------------------------------------------------- |
| `show_note`, `read_entry`        | `model`, `app` | Read-only queries; `show_note` opens the View and returns blocks and summary              |
| `update_note`                    | `model`        | Validate and replace the in-memory model, writable sessions only                          |
| `save`                           | `model`        | Confirm a Checkpoint; optional `expectCid` supports CAS conflict resolution               |
| `load_bundle`                    | `model`        | Load `{bundleCid, force?: boolean}` in-place; dirty/pending drafts require explicit force |
| `set_citations`                  | `model`        | Update citations/panel/picking/focus without making content dirty                         |
| `session_state`                  | `app`          | Read the authoritative model and metadata                                                 |
| `close`, `session_suspend`       | `app`          | Close with the confirmed CID or suspend a recoverable draft                               |
| `restore_draft`, `discard_draft` | `model`        | Conditional pending-draft recovery tools                                                  |

`close` submits `confirmedCid` (the input CID until saved), never unsaved edits.
The View cannot perform Agent-only writes. Queries expose no arbitrary paths or
Store access. `load_bundle` is the explicit Agent-controlled Bundle switch.

## Build and validation

From the repository root with the specified Node/pnpm and installed
dependencies:

```sh
pnpm --filter @ipab/open-note build
pnpm --filter @ipab/open-note typecheck
pnpm --filter @ipab/open-note test-ci
pnpm exec eslint bundles/open-note --max-warnings=0
pnpm exec prettier --check bundles/open-note
```

The build derives exact types with `supportedTypes(noteViewer)` and passes them
to `prepareApp`. Trusted prebuild bundles the Node entry and a self-contained
offline View (`resources/mcp/editor.html`, `ui://ipab-open-note/editor`).
Outputs are `dist/app.car`, `dist/app.source.car`, `dist/note.car`, and
`dist/note-v2.car`. Building does not register or publish them.

Unit/mock tests cover dual-format codecs, bounded IO, cancellation, queries,
Agent-only operators, save/CAS, draft recovery, `load_bundle`, `set_citations`,
read-only rendering, bidirectional citations and the zero-port lifecycle.
Release E2E tests additionally exercise built CARs over real Daemon IPC.

Registration is a separate explicit action, for each exact type:

```sh
ipab binding set TYPE_CID APP_CID --swarm URL_OR_ALIAS
ipab open CONTENT_CID --swarm URL_OR_ALIAS
```
