import type {
  SetCitationsInput,
  ViewerCitationsDirective,
  ViewerSession,
} from "@ipab/viewer-sdk";

export const MAX_KERNEL_PAYLOAD_BYTES = 65_536;
export const KERNEL_RESPONSE_SAFETY_MARGIN_BYTES = 1_024;
export const MAX_SAFE_RESPONSE_BYTES =
  MAX_KERNEL_PAYLOAD_BYTES - KERNEL_RESPONSE_SAFETY_MARGIN_BYTES;

export interface MeasureToolResultOptions {
  readonly includeIsError: boolean;
  readonly text?: string;
}

export function measureJsonRpcToolResultBytes(
  payload: Record<string, unknown>,
  options: MeasureToolResultOptions,
): number {
  const response = {
    jsonrpc: "2.0",
    id: "00000000-0000-0000-0000-000000000000",
    result: {
      ...(options.includeIsError ? { isError: false } : {}),
      content: [
        { type: "text", text: options.text ?? JSON.stringify(payload) },
      ],
      structuredContent: payload,
    },
  };
  return Buffer.byteLength(JSON.stringify(response), "utf8");
}

function summarizeCitationsInput(input: SetCitationsInput): string {
  if (input.citations === undefined) {
    return "Updated viewer citations panel state";
  }
  if (input.citations.length === 0) {
    return "Cleared viewer citations";
  }
  return `Updated viewer citations (${String(input.citations.length)} item${input.citations.length === 1 ? "" : "s"})`;
}

export function guardViewerSessionPayloadBudget<Model>(
  session: ViewerSession<Model>,
  maxResponseBytes: number = MAX_SAFE_RESPONSE_BYTES,
): ViewerSession<Model> {
  return {
    viewer: session.viewer,
    bundleCid: session.bundleCid,
    readOnly: session.readOnly,
    get status() {
      return session.status;
    },
    get revision() {
      return session.revision;
    },
    closed: session.closed,
    state: () => session.state(),
    query: (name, input, signal) => session.query(name, input, signal),
    subscribe: (listener) => session.subscribe(listener),
    close: () => session.close(),
    setCitations(input) {
      if (session.status !== "open") {
        return session.setCitations(input);
      }
      const current = session.state();
      const nextSeq = (current.meta.citations?.seq ?? 0) + 1;
      const candidateCitations: ViewerCitationsDirective = {
        seq: nextSeq,
        ...(input.citations !== undefined
          ? { citations: input.citations }
          : {}),
        ...(input.panelOpen !== undefined
          ? { panelOpen: input.panelOpen }
          : {}),
        ...(input.picking !== undefined ? { picking: input.picking } : {}),
        ...(input.focus !== undefined ? { focus: input.focus } : {}),
        ...(input.scroll !== undefined ? { scroll: input.scroll } : {}),
      };

      const setCitationsBytes = measureJsonRpcToolResultBytes(
        {
          citations: candidateCitations,
          revision: current.meta.revision,
          bundleCid: current.meta.bundleCid,
        },
        {
          includeIsError: true,
          text: summarizeCitationsInput(input),
        },
      );
      if (setCitationsBytes > maxResponseBytes) {
        throw new Error(
          `Serialized set_citations response (${String(setCitationsBytes)} bytes) exceeds safe kernel payload budget (${String(maxResponseBytes)} bytes)`,
        );
      }

      const sessionStateBytes = measureJsonRpcToolResultBytes(
        {
          model: current.model,
          meta: {
            ...current.meta,
            citations: candidateCitations,
          },
        },
        { includeIsError: false },
      );
      if (sessionStateBytes > maxResponseBytes) {
        throw new Error(
          `Serialized session_state response (${String(sessionStateBytes)} bytes) exceeds safe kernel payload budget (${String(maxResponseBytes)} bytes)`,
        );
      }

      return session.setCitations(input);
    },
    setViewState(nextState) {
      if (session.status !== "open" || session.viewer.viewState === undefined) {
        return session.setViewState(nextState);
      }
      const candidateViewState: unknown =
        session.viewer.viewState.schema.parse(nextState);
      const current = session.state();
      const nextSeq = (current.meta.viewStateSeq ?? 0) + 1;

      const viewStateBytes = measureJsonRpcToolResultBytes(
        {
          viewState: candidateViewState,
          viewStateSeq: nextSeq,
          revision: current.meta.revision,
          bundleCid: current.meta.bundleCid,
        },
        { includeIsError: true },
      );
      if (viewStateBytes > maxResponseBytes) {
        throw new Error(
          `Serialized view state response (${String(viewStateBytes)} bytes) exceeds safe kernel payload budget (${String(maxResponseBytes)} bytes)`,
        );
      }

      const sessionStateBytes = measureJsonRpcToolResultBytes(
        {
          model: current.model,
          meta: {
            ...current.meta,
            viewState: candidateViewState,
            viewStateSeq: nextSeq,
          },
        },
        { includeIsError: false },
      );
      if (sessionStateBytes > maxResponseBytes) {
        throw new Error(
          `Serialized session_state response (${String(sessionStateBytes)} bytes) exceeds safe kernel payload budget (${String(maxResponseBytes)} bytes)`,
        );
      }

      return session.setViewState(candidateViewState);
    },
  };
}
