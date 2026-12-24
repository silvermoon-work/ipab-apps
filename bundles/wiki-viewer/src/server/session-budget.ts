export const MAX_KERNEL_PAYLOAD_BYTES = 65_536;
export const KERNEL_RESPONSE_SAFETY_MARGIN_BYTES = 1_024;
export const MAX_SAFE_RESPONSE_BYTES =
  MAX_KERNEL_PAYLOAD_BYTES - KERNEL_RESPONSE_SAFETY_MARGIN_BYTES;

export interface MeasureToolResultOptions {
  readonly includeIsError: boolean;
  readonly text?: string;
}

export function measureJsonRpcToolResultBytes(
  payload: unknown,
  options: MeasureToolResultOptions = { includeIsError: false },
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
