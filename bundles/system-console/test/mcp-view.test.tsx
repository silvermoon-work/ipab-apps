// @vitest-environment jsdom
import type * as McpAppsViewModule from "@ipab/mcp-apps-sdk/view";
import type { McpAppViewClient } from "@ipab/mcp-apps-sdk/view";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@ipab/mcp-apps-sdk/view", async (importOriginal) => {
  const actual = await importOriginal<typeof McpAppsViewModule>();
  return {
    ...actual,
    connectMcpAppView: vi.fn().mockResolvedValue({
      callTool: vi.fn().mockResolvedValue({
        structuredContent: {
          reachable: true,
          info: {
            abiVersion: "1.0.0",
            implementation: { name: "ipab-kernel", version: "0.3.0" },
            deviceId: "dev-local",
            headCid: "bafyhead1",
            cursor: "cur-1",
          },
          appCid: "bafyapp1",
          events: {
            version: 1,
            connected: true,
            stale: false,
            contentVersion: 0,
            sessionsVersion: 0,
            trustVersion: 0,
            lastCursor: "cur-1",
            lastError: null,
          },
        },
      }),
    }),
  };
});

import {
  extractStructuredResult,
  McpConsoleClient,
  mountConsoleView,
} from "../src/web/mcp-view.js";

describe("mcp-view bridge", { tags: ["unit"] }, () => {
  it("extracts structured results and surfaces tool errors", () => {
    expect(
      extractStructuredResult("kernel_overview", {
        structuredContent: { ok: true },
      }),
    ).toEqual({ ok: true });

    expect(() =>
      extractStructuredResult("kernel_overview", {
        isError: true,
        content: [{ type: "text", text: "NOT_FOUND: missing" }],
      }),
    ).toThrow("NOT_FOUND: missing");

    expect(() =>
      extractStructuredResult("kernel_overview", {
        isError: true,
      }),
    ).toThrow("Tool kernel_overview failed.");

    expect(() => extractStructuredResult("kernel_overview", {})).toThrow(
      "Tool kernel_overview returned no structuredContent.",
    );
  });

  it("forwards all ConsoleClientPort methods to MCP server tools", async () => {
    const callTool = vi
      .fn()
      .mockResolvedValue({ structuredContent: { ok: true } });
    const fakeView = {
      callTool,
    } as unknown as McpAppViewClient;
    const client = new McpConsoleClient(fakeView);

    await client.kernelOverview();
    await client.events();
    await client.contentBrowse({ action: "list", path: "/" });
    await client.sessionQuery({ action: "list" });
    await client.sessionStop({ sessionId: "s1", confirmSessionId: "s1" });
    await client.sessionKill({
      sessionId: "s1",
      confirmSessionId: "s1",
      confirmKill: true,
    });
    await client.trustOverview({ action: "inspect" });
    await client.l1HostStatus();
    await client.l1Services({ action: "list" });
    await client.l1Activities({ action: "list" });
    await client.l1AppsBindings();

    expect(callTool.mock.calls.map((c) => c[0] as string)).toEqual([
      "kernel_overview",
      "console_events",
      "content_browse",
      "session_query",
      "session_stop",
      "session_kill",
      "trust_overview",
      "l1_host_status",
      "l1_services",
      "l1_activities",
      "l1_apps_bindings",
    ]);
  });

  it("mounts ConsoleApp into a DOM container via connectMcpAppView", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    await act(async () => {
      await mountConsoleView(container);
    });
    expect(
      container.querySelector('[data-testid="system-console"]'),
    ).not.toBeNull();
    container.remove();
  });

  it("auto-mounts ConsoleApp into #console when imported", async () => {
    const container = document.createElement("div");
    container.id = "console";
    document.body.appendChild(container);
    try {
      vi.resetModules();
      await act(async () => {
        await import("../src/web/mcp-view.js");
        await Promise.resolve();
      });
      expect(
        container.querySelector('[data-testid="system-console"]'),
      ).not.toBeNull();
    } finally {
      container.remove();
    }
  });
});
