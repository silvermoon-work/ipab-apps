import {
  connectMcpAppView,
  type McpAppViewClient,
} from "@ipab/mcp-apps-sdk/view";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { InspectorApp } from "../shared/InspectorApp.js";
import type {
  InspectRootResponse,
  InspectorClientPort,
  ListChildrenInput,
  ListChildrenResponse,
  ReadSliceInput,
  ReadSliceResponse,
} from "../shared/model.js";

interface ToolCallEnvelope {
  readonly isError?: boolean;
  readonly structuredContent?: Record<string, unknown>;
  readonly content?: readonly {
    readonly type?: string;
    readonly text?: string;
  }[];
}

function unwrapStructured<T>(result: unknown, toolName: string): T {
  const envelope = result as ToolCallEnvelope | null | undefined;
  if (envelope?.isError) {
    const structured = envelope.structuredContent;
    const message =
      (typeof structured?.["message"] === "string"
        ? structured["message"]
        : undefined) ??
      envelope.content?.find((item) => typeof item.text === "string")?.text ??
      `${toolName} failed.`;
    throw new Error(message);
  }
  if (!envelope?.structuredContent) {
    throw new Error(`${toolName} returned no structuredContent.`);
  }
  return envelope.structuredContent as T;
}

export function createMcpInspectorClient(
  view: Pick<McpAppViewClient, "callTool">,
): InspectorClientPort {
  return {
    async inspectRoot(): Promise<InspectRootResponse> {
      return unwrapStructured<InspectRootResponse>(
        await view.callTool("inspect_root", {}),
        "inspect_root",
      );
    },
    async listChildren(
      input: ListChildrenInput,
    ): Promise<ListChildrenResponse> {
      return unwrapStructured<ListChildrenResponse>(
        await view.callTool("list_children", {
          path: input.path,
          cursor: input.cursor ?? null,
          limit: input.limit,
        }),
        "list_children",
      );
    },
    async readSlice(input: ReadSliceInput): Promise<ReadSliceResponse> {
      return unwrapStructured<ReadSliceResponse>(
        await view.callTool("read_slice", {
          path: input.path,
          offset: input.offset,
          length: input.length,
        }),
        "read_slice",
      );
    },
  };
}

export function McpInspectorRoot() {
  const [client, setClient] = useState<InspectorClientPort | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    connectMcpAppView({
      appInfo: { name: "ipab-bundle-inspector", version: "0.0.0" },
    })
      .then((view) => {
        if (!active) return;
        setClient(createMcpInspectorClient(view));
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      active = false;
    };
  }, []);

  if (error) {
    return (
      <main className="bi-shell bi-center">
        <div className="bi-status-card bi-error-card" role="alert">
          <h2>Connection failed</h2>
          <p>{error}</p>
        </div>
      </main>
    );
  }
  if (!client) {
    return (
      <main className="bi-shell bi-center" aria-busy="true">
        <div className="bi-status-card">Connecting to Bundle Inspector…</div>
      </main>
    );
  }
  return <InspectorApp client={client} />;
}

/* c8 ignore start */
const mountEl =
  typeof document !== "undefined" ? document.getElementById("inspector") : null;
if (mountEl) {
  createRoot(mountEl).render(
    <StrictMode>
      <McpInspectorRoot />
    </StrictMode>,
  );
}
/* c8 ignore stop */
