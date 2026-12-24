import {
  connectMcpAppView,
  type McpAppViewClient,
} from "@ipab/mcp-apps-sdk/view";
import { createRoot } from "react-dom/client";
import { ConsoleApp } from "../shared/ConsoleApp.js";
import type {
  ConsoleClientPort,
  ConsoleEventsState,
  ContentBrowseRequest,
  ContentBrowseResponse,
  KernelOverviewResponse,
  L1ActivitiesRequest,
  L1ActivitiesResponse,
  L1AppsBindingsRequest,
  L1AppsBindingsResponse,
  L1HostStatusResponseDto,
  L1ServicesRequest,
  L1ServicesResponse,
  SessionActionResponse,
  SessionKillRequest,
  SessionQueryRequest,
  SessionQueryResponse,
  SessionStopRequest,
  TrustOverviewRequest,
  TrustOverviewResponse,
} from "../shared/model.js";

interface ToolCallEnvelope {
  readonly isError?: boolean | undefined;
  readonly structuredContent?: unknown;
  readonly content?:
    | readonly {
        readonly type?: string | undefined;
        readonly text?: string | undefined;
      }[]
    | undefined;
}

export function extractStructuredResult<T>(
  toolName: string,
  result: ToolCallEnvelope,
): T {
  if (result.isError) {
    const firstText = result.content?.find(
      (item) => item.type === "text" && typeof item.text === "string",
    )?.text;
    throw new Error(firstText ?? `Tool ${toolName} failed.`);
  }
  if (
    result.structuredContent !== undefined &&
    result.structuredContent !== null
  ) {
    return result.structuredContent as T;
  }
  throw new Error(`Tool ${toolName} returned no structuredContent.`);
}

export class McpConsoleClient implements ConsoleClientPort {
  private readonly view: McpAppViewClient;

  constructor(view: McpAppViewClient) {
    this.view = view;
  }

  private async call<T>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    const result = await this.view.callTool(name, args);
    return extractStructuredResult<T>(name, result);
  }

  kernelOverview(): Promise<KernelOverviewResponse> {
    return this.call<KernelOverviewResponse>("kernel_overview", {});
  }

  events(): Promise<ConsoleEventsState> {
    return this.call<ConsoleEventsState>("console_events", {});
  }

  contentBrowse(request: ContentBrowseRequest): Promise<ContentBrowseResponse> {
    return this.call<ContentBrowseResponse>("content_browse", { ...request });
  }

  sessionQuery(request: SessionQueryRequest): Promise<SessionQueryResponse> {
    return this.call<SessionQueryResponse>("session_query", { ...request });
  }

  sessionStop(request: SessionStopRequest): Promise<SessionActionResponse> {
    return this.call<SessionActionResponse>("session_stop", { ...request });
  }

  sessionKill(request: SessionKillRequest): Promise<SessionActionResponse> {
    return this.call<SessionActionResponse>("session_kill", { ...request });
  }

  trustOverview(request: TrustOverviewRequest): Promise<TrustOverviewResponse> {
    return this.call<TrustOverviewResponse>("trust_overview", { ...request });
  }

  l1HostStatus(): Promise<L1HostStatusResponseDto> {
    return this.call<L1HostStatusResponseDto>("l1_host_status", {});
  }

  l1Services(request: L1ServicesRequest): Promise<L1ServicesResponse> {
    return this.call<L1ServicesResponse>("l1_services", { ...request });
  }

  l1Activities(request: L1ActivitiesRequest): Promise<L1ActivitiesResponse> {
    return this.call<L1ActivitiesResponse>("l1_activities", { ...request });
  }

  l1AppsBindings(
    request?: L1AppsBindingsRequest,
  ): Promise<L1AppsBindingsResponse> {
    return this.call<L1AppsBindingsResponse>("l1_apps_bindings", {
      ...(request ?? {}),
    });
  }
}

export async function mountConsoleView(container: HTMLElement): Promise<void> {
  const view = await connectMcpAppView({
    appInfo: {
      name: "ipab-system-console-view",
      version: "0.0.0",
    },
  });
  const client = new McpConsoleClient(view);
  createRoot(container).render(<ConsoleApp client={client} />);
}

const rootElement =
  typeof document !== "undefined" ? document.getElementById("console") : null;
if (rootElement) {
  void mountConsoleView(rootElement);
}
