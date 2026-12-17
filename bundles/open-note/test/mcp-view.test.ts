// @vitest-environment jsdom
import {
  mountViewerSelection,
  type ViewerSessionState,
} from "@ipab/viewer-sdk/view";
import type * as ViewerView from "@ipab/viewer-sdk/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountMcpNoteView } from "../src/mcp-view.js";
import { parseMarkdownBlocks } from "../src/markdown-blocks.js";
import type { NoteModel } from "../src/model.js";

vi.mock("@ipab/viewer-sdk/view", async (original) => {
  const actual = await original<typeof ViewerView>();
  return {
    ...actual,
    mountViewerSelection: vi.fn(actual.mountViewerSelection),
  };
});

interface RpcMessage {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

function createHostHarness() {
  const sent: RpcMessage[] = [];
  let state: ViewerSessionState<NoteModel> = {
    model: {
      title: "Spec Note",
      text: "# Intro\n\nFirst paragraph.\n\n- One\n- Two\n\n```ts\nconst n = 1;\n```\n\n> Quote",
    },
    meta: {
      revision: 0,
      confirmedCid: "input-cid",
      dirty: false,
      readOnly: false,
      status: "open",
      bundle: { cid: "input-cid", typeCid: "note-type" },
      target: null,
      pendingDraft: null,
    },
  };
  const parentMock = {
    postMessage(message: unknown) {
      const rpc = message as RpcMessage;
      sent.push(rpc);
      if (rpc.id === undefined) return;
      const id = rpc.id;
      queueMicrotask(() => {
        if (rpc.method === "ui/initialize") {
          dispatch({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2026-01-26",
              hostContext: { theme: "dark", displayMode: "inline" },
            },
          });
        } else if (rpc.method === "tools/call") {
          dispatch({
            jsonrpc: "2.0",
            id,
            result: { content: [], structuredContent: state },
          });
        } else {
          dispatch({ jsonrpc: "2.0", id, result: {} });
        }
      });
    },
  };
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: parentMock,
  });
  function dispatch(payload: RpcMessage): void {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: payload,
        source: parentMock as unknown as MessageEventSource,
      }),
    );
  }
  return {
    sent,
    get state() {
      return state;
    },
    update(next: ViewerSessionState<NoteModel>) {
      state = next;
    },
    end() {
      dispatch({
        jsonrpc: "2.0",
        method: "ui/notifications/session-updated",
        params: { sessionId: "note-session", eventSeq: 1, status: "finished" },
      });
    },
  };
}

function selectionUi(): ShadowRoot {
  return document.querySelector("[data-ipab-selection-host]")!.shadowRoot!;
}

function click(action: string): void {
  selectionUi()
    .querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!
    .click();
}

async function poll(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1500);
}

describe("Open Note read-only Viewer", { tags: ["unit"] }, () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(mountViewerSelection).mockClear();
    document.head.replaceChildren();
    document.body.replaceChildren();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 10,
      y: 80,
      top: 80,
      left: 10,
      bottom: 120,
      right: 310,
      width: 300,
      height: 40,
      toJSON: () => ({}),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function mount() {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const view = await mountMcpNoteView({
      root,
      document,
      window,
      updateDebounceMs: 0,
      pollIntervalMs: 1500,
    });
    return { root, view };
  }

  it("renders full safe Markdown blocks and metadata without any editing or save entry", async () => {
    const host = createHostHarness();
    host.update({
      ...host.state,
      model: {
        title: "<img src=x onerror=alert(1)>",
        text: `${host.state.model.text}\n\n<script>not executable</script>`,
      },
    });
    const { root, view } = await mount();
    try {
      expect(root.querySelector("h1")!.textContent).toBe(
        host.state.model.title,
      );
      expect(
        root.querySelector("input,textarea,form,[contenteditable],button"),
      ).toBeNull();
      expect(root.querySelector("script,img")).toBeNull();
      expect(root.querySelector("#revision")!.textContent).toBe("rev 0");
      expect(root.querySelector("#dirty-badge")!.textContent).toBe("clean");
      expect(root.querySelector("#confirmed-cid")!.textContent).toContain(
        "input-cid",
      );
      expect(view.runtime).not.toHaveProperty("apply");
      expect(view.runtime).not.toHaveProperty("save");
      const blocks = parseMarkdownBlocks(host.state.model);
      expect(root.querySelectorAll("[data-ipab-target]")).toHaveLength(
        blocks.length,
      );
      for (const block of blocks) {
        const node = root.querySelector(`[data-ipab-target="${block.id}"]`)!;
        expect(node.getAttribute("data-ipab-label")).toBe(block.label);
        expect(node.getAttribute("data-ipab-kind")).toBe(block.kind);
        expect(node.getAttribute("data-ipab-excerpt")).toBe(block.excerpt);
        expect(node.textContent).toBe(
          block.kind === "title" || block.kind === "heading"
            ? block.label
            : block.raw,
        );
      }
      expect(mountViewerSelection).toHaveBeenCalledWith(
        view.runtime,
        expect.objectContaining({
          strategy: { type: "dom", root: root.querySelector("#blocks") },
          position: "bottom-right",
          zIndex: { overlay: 20, dock: 30 },
        }),
      );
      host.update({
        ...host.state,
        model: { title: "Agent edit", text: "New paragraph" },
        meta: { ...host.state.meta, revision: 1, dirty: true },
      });
      await poll();
      expect(root.querySelector("h1")!.textContent).toBe("Agent edit");
      expect(root.querySelector("#revision")!.textContent).toBe("rev 1");
      expect(root.querySelector("#dirty-badge")!.textContent).toBe("dirty");
      host.update({
        ...host.state,
        meta: { ...host.state.meta, dirty: false, confirmedCid: "saved-cid" },
      });
      await poll();
      expect(root.querySelector("#dirty-badge")!.textContent).toBe("clean");
      expect(root.querySelector("#confirmed-cid")!.textContent).toContain(
        "saved-cid",
      );
      expect(
        host.sent
          .filter((rpc) => rpc.method === "tools/call")
          .every((rpc) => rpc.params?.["name"] === "session_state"),
      ).toBe(true);
    } finally {
      view.dispose();
    }
    expect(document.querySelector("[data-ipab-selection-host]")).toBeNull();
  });

  it("synchronizes human [1]/[2] picks, refreshes surviving DOM citations, and clears on Bundle switch", async () => {
    const host = createHostHarness();
    const { root, view } = await mount();
    try {
      click("toggle-panel");
      root.querySelector<HTMLElement>('[data-ipab-target="title"]')!.click();
      root.querySelector<HTMLElement>('[data-ipab-target="block-1"]')!.click();
      await vi.advanceTimersByTimeAsync(1000);
      expect(
        selectionUi()
          .querySelector('[data-locator="title"]')!
          .getAttribute("data-ref"),
      ).toBe("1");
      expect(
        selectionUi()
          .querySelector('[data-locator="block-1"]')!
          .getAttribute("data-ref"),
      ).toBe("2");
      const contexts = host.sent.filter(
        (rpc) => rpc.method === "ui/update-model-context",
      );
      expect(JSON.stringify(contexts.at(-1)?.params)).toContain("[1]");
      expect(JSON.stringify(contexts.at(-1)?.params)).toContain("[2]");
      expect(JSON.stringify(contexts.at(-1)?.params)).toContain(
        "First paragraph.",
      );
      expect(selectionUi().querySelectorAll(".ref-badge")).toHaveLength(2);
      host.update({
        ...host.state,
        model: { title: "Retitled", text: "" },
        meta: { ...host.state.meta, revision: 1, dirty: true },
      });
      await poll();
      expect(
        selectionUi().querySelector('[data-locator="title"]')!.textContent,
      ).toContain("Retitled");
      expect(
        selectionUi().querySelector('[data-locator="block-1"]'),
      ).toBeNull();
      host.update({
        ...host.state,
        model: { title: "New Bundle", text: "Other" },
        meta: {
          ...host.state.meta,
          revision: 2,
          dirty: false,
          confirmedCid: "other-cid",
          bundle: { cid: "other-cid", typeCid: "note-type" },
        },
      });
      await poll();
      expect(root.querySelector("h1")!.textContent).toBe("New Bundle");
      expect(selectionUi().querySelectorAll("[data-locator]")).toHaveLength(0);
    } finally {
      view.dispose();
    }
  });

  it("applies Agent citations after rendering new nodes, opening the panel, picking and focusing", async () => {
    const host = createHostHarness();
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scroll,
    });
    const { root, view } = await mount();
    try {
      host.update({
        ...host.state,
        model: {
          title: "Agent",
          text: "One\n\nTwo\n\nThree\n\nFour\n\nFive\n\nNew target",
        },
        meta: {
          ...host.state.meta,
          revision: 1,
          dirty: true,
          citations: {
            seq: 1,
            citations: [{ locator: "block-5", ref: 2 }],
            panelOpen: true,
            picking: true,
            focus: 2,
          },
        },
      });
      await poll();
      expect(
        root.querySelector('[data-ipab-target="block-5"]')!.textContent,
      ).toBe("New target");
      expect(
        selectionUi()
          .querySelector('[data-locator="block-5"]')!
          .getAttribute("data-focused"),
      ).toBe("true");
      expect(
        selectionUi()
          .querySelector('[data-action="toggle-panel"]')!
          .getAttribute("data-picking"),
      ).toBe("true");
      expect(selectionUi().querySelector<HTMLElement>(".panel")!.hidden).toBe(
        false,
      );
      expect(scroll).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "center",
      });
      expect(selectionUi().querySelectorAll(".ref-badge")).toHaveLength(1);
      host.update({
        ...host.state,
        meta: {
          ...host.state.meta,
          citations: {
            seq: 2,
            citations: [],
            panelOpen: false,
            picking: false,
          },
        },
      });
      await poll();
      expect(selectionUi().querySelectorAll("[data-locator]")).toHaveLength(0);
      expect(
        selectionUi()
          .querySelector('[data-action="toggle-panel"]')!
          .getAttribute("data-picking"),
      ).toBe("false");
    } finally {
      view.dispose();
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
    expect(document.querySelector("[data-ipab-selection-host]")).toBeNull();
  });

  it("keeps a read-only snapshot when the session ends", async () => {
    const host = createHostHarness();
    const { root, view } = await mount();
    try {
      host.end();
      await poll();
      expect(root.querySelector("#status")!.textContent).toContain(
        "Session ended",
      );
      expect(root.querySelector("h1")!.textContent).toBe("Spec Note");
      expect(root.querySelector("input,textarea,button")).toBeNull();
    } finally {
      view.dispose();
    }
  });
});
