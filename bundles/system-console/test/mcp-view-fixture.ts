import {
  connectMcpAppView,
  type McpAppMessageEventLike,
  type McpAppWindowLike,
} from "@ipab/mcp-apps-sdk/view";

export async function createTestParentView(
  connect: typeof connectMcpAppView = connectMcpAppView,
  onMessage?: (message: unknown) => void,
) {
  const listeners = new Set<(event: McpAppMessageEventLike) => void>();
  const hostWindow: McpAppWindowLike = {
    parent: {
      postMessage(message) {
        onMessage?.(message);
        const request = message as { id?: number; method?: string };
        if (request.id === undefined) return;
        const result =
          request.method === "ui/initialize"
            ? {
                protocolVersion: "2026-01-26",
                hostCapabilities: {},
                hostContext: { theme: "dark" },
              }
            : {};
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener({
              source: hostWindow.parent,
              data: { jsonrpc: "2.0", id: request.id, result },
            });
          }
        });
      },
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };
  return connect({
    appInfo: { name: "console-test", version: "1" },
    window: hostWindow,
  });
}
