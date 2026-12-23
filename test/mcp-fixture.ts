import {
  MAX_PAYLOAD_BYTES,
  decodePayloadBytes,
  encodePayloadBytes,
} from "@ipab/app-sdk";
import { spawnKernel } from "@ipab/kernel";
import {
  KernelClient,
  type Exit,
  type KernelInfo,
  type PublicJwk,
  type Snapshot,
} from "@ipab/kernel-client";
import {
  createHash,
  generateKeyPairSync,
  sign as cryptoSign,
  type KeyObject,
} from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function toBase64Url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? TEXT_ENCODER.encode(input) : input;
  return Buffer.from(bytes).toString("base64url");
}

function signCompactJws(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: KeyObject,
): string {
  const signingInput = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(payload))}`;
  const signature = cryptoSign(
    null,
    Buffer.from(signingInput, "utf8"),
    privateKey,
  );
  return `${signingInput}.${toBase64Url(signature)}`;
}

export interface McpToolCallResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpResourceReadResult {
  contents: Array<{ uri: string; mimeType?: string; text?: string }>;
}

export interface McpKernelSession {
  readonly sessionId: string;
  readonly maxRequestBytes: number;
  readonly maxResponseBytes: number;
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  notify(method: string, params?: Record<string, unknown>): Promise<void>;
  initialize(): Promise<unknown>;
  listTools(): Promise<Array<{ name: string; description?: string }>>;
  callTool(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<McpToolCallResult>;
  listResources(): Promise<Array<{ uri: string; mimeType?: string }>>;
  readResource(uri: string): Promise<McpResourceReadResult>;
  stop(): Promise<void>;
}

export type ExpectedSessionExit = "normal" | "killed" | "any";

export interface SessionLifecycleClient {
  inspect(input: { sessionId: string }): Promise<Pick<Snapshot, "process">>;
  stop(input: { sessionId: string }): Promise<unknown>;
  kill(input: { sessionId: string }): Promise<unknown>;
}

export interface WaitForSessionExitOptions {
  readonly timeoutMs?: number;
  readonly expect?: ExpectedSessionExit;
  readonly pollIntervalMs?: number;
}

export interface StopSessionGracefullyOptions {
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export interface StartMcpSessionOptions {
  readonly expectExit?: "normal" | "killed";
}

export const SESSION_STOP_TIMEOUT_MS = 10_000;

export function formatSessionExit(exit: Exit): string {
  switch (exit.kind) {
    case "code":
      return `code(${String(exit.code)})`;
    case "signal":
      return `signal(${String(exit.signal)})`;
    case "killed":
      return "killed";
    case "unknown":
      return "unknown";
  }
}

export function assertNormalSessionExit(sessionId: string, exit: Exit): void {
  if (exit.kind !== "code" || exit.code !== 0) {
    throw new Error(
      `Session ${sessionId} exited abnormally with ${formatSessionExit(exit)} (expected exit code 0)`,
    );
  }
}

export function assertKilledSessionExit(sessionId: string, exit: Exit): void {
  if (exit.kind !== "killed" && exit.kind !== "signal") {
    throw new Error(
      `Session ${sessionId} exited with ${formatSessionExit(exit)} (expected killed or signal)`,
    );
  }
}

export async function waitForSessionExit(
  sessionClient: Pick<SessionLifecycleClient, "inspect">,
  sessionId: string,
  options: WaitForSessionExitOptions = {},
): Promise<Exit> {
  const timeoutMs = options.timeoutMs ?? SESSION_STOP_TIMEOUT_MS;
  const expected = options.expect ?? "normal";
  const pollIntervalMs = options.pollIntervalMs ?? 50;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const inspected = await sessionClient.inspect({ sessionId });
    if (inspected.process.state.kind === "exited") {
      const { exit } = inspected.process.state;
      if (expected === "normal") {
        assertNormalSessionExit(sessionId, exit);
      } else if (expected === "killed") {
        assertKilledSessionExit(sessionId, exit);
      }
      return exit;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Session ${sessionId} did not exit within ${String(timeoutMs)}ms (state=${inspected.process.state.kind})`,
      );
    }
    await delay(pollIntervalMs);
  }
}

export async function stopSessionGracefully(
  sessionClient: Pick<SessionLifecycleClient, "inspect" | "stop">,
  sessionId: string,
  options: StopSessionGracefullyOptions = {},
): Promise<Exit> {
  const inspected = await sessionClient.inspect({ sessionId });
  if (inspected.process.state.kind === "exited") {
    assertNormalSessionExit(sessionId, inspected.process.state.exit);
    return inspected.process.state.exit;
  }
  await sessionClient.stop({ sessionId });
  return waitForSessionExit(sessionClient, sessionId, {
    expect: "normal",
    ...options,
  });
}

export interface KernelTestFixture {
  readonly root: string;
  readonly stateDir: string;
  readonly client: KernelClient;
  readonly info: KernelInfo;
  readonly trustRoot: string;
  readonly publicJwk: PublicJwk;
  uploadCar(carPath: string): Promise<string>;
  approveApp(appCid: string): Promise<{ initialTrusted: boolean }>;
  startMcpSession(
    appCid: string,
    argv?: string[],
    options?: StartMcpSessionOptions,
  ): Promise<McpKernelSession>;
  waitForSessionExit(
    sessionId: string,
    options?: WaitForSessionExitOptions,
  ): Promise<Exit>;
  close(): Promise<void>;
}

export async function kernelFixture(): Promise<KernelTestFixture> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ipab-kernel-e2e-")),
  );
  const stateDir = join(root, "state");
  await mkdir(stateDir, { recursive: true });
  const trustRootPath = join(root, "trust-root.jwk.json");

  const generateIdentity = () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const exportedJwk = publicKey.export({ format: "jwk" });
    if (
      exportedJwk.kty !== "OKP" ||
      exportedJwk.crv !== "Ed25519" ||
      typeof exportedJwk.x !== "string"
    ) {
      throw new Error("Unexpected Ed25519 JWK export");
    }
    const publicJwk: PublicJwk = {
      kty: "OKP",
      crv: "Ed25519",
      x: exportedJwk.x,
    };
    const keyId = createHash("sha256")
      .update(JSON.stringify({ crv: "Ed25519", kty: "OKP", x: publicJwk.x }))
      .digest("base64url");
    return { publicJwk, privateKey, keyId };
  };

  const coldRoot = generateIdentity();
  const deviceIdentity = generateIdentity();
  await writeFile(
    trustRootPath,
    JSON.stringify(coldRoot.publicJwk, null, 2),
    "utf8",
  );
  await chmod(trustRootPath, 0o400);

  const kernel = spawnKernel(
    [
      "--state-dir",
      stateDir,
      "--trust-root",
      trustRootPath,
      "--init-trust",
      "--node-bin",
      process.execPath,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let diagnostic = "";
  kernel.stdout?.on("data", (chunk: Buffer) => {
    diagnostic += chunk.toString();
  });
  kernel.stderr?.on("data", (chunk: Buffer) => {
    diagnostic += chunk.toString();
  });

  const exited = new Promise<void>((resolve, reject) => {
    kernel.once("error", reject);
    kernel.once("close", () => {
      resolve();
    });
  });

  const client = new KernelClient({ stateDir });
  const startedSessions = new Set<string>();
  const killedSessions = new Set<string>();
  let decisionCounter = 0;

  const stopManagedSession = async (
    sessionId: string,
    timeoutMs = SESSION_STOP_TIMEOUT_MS,
  ): Promise<void> => {
    try {
      await stopSessionGracefully(client.session, sessionId, { timeoutMs });
      startedSessions.delete(sessionId);
    } catch (error) {
      const current = await client.session
        .inspect({ sessionId })
        .catch(() => undefined);
      if (current?.process.state.kind === "exited") {
        startedSessions.delete(sessionId);
      }
      throw error;
    }
  };

  const close = async () => {
    const errors: unknown[] = [];
    for (const sessionId of [...startedSessions]) {
      try {
        await stopManagedSession(sessionId);
      } catch (stopError) {
        errors.push(
          new Error(
            `Graceful stop failed for session ${sessionId}; falling back to kill`,
            { cause: stopError },
          ),
        );
        try {
          const current = await client.session.inspect({ sessionId });
          if (current.process.state.kind !== "exited") {
            await client.session.kill({ sessionId });
            await waitForSessionExit(client.session, sessionId, {
              timeoutMs: 5_000,
              expect: "any",
            });
          }
          startedSessions.delete(sessionId);
        } catch (killError) {
          errors.push(killError);
        }
      }
    }
    for (const sessionId of [...killedSessions]) {
      try {
        const current = await client.session.inspect({ sessionId });
        if (current.process.state.kind === "exited") {
          assertKilledSessionExit(sessionId, current.process.state.exit);
        } else {
          await client.session.kill({ sessionId });
          await waitForSessionExit(client.session, sessionId, {
            timeoutMs: 5_000,
            expect: "killed",
          });
        }
        killedSessions.delete(sessionId);
      } catch (killError) {
        errors.push(killError);
      }
    }
    try {
      if (kernel.exitCode === null && kernel.signalCode === null) {
        kernel.kill();
      }
      const deadline = Date.now() + 5_000;
      while (
        kernel.exitCode === null &&
        kernel.signalCode === null &&
        Date.now() < deadline
      ) {
        await delay(50);
      }
      await exited;
    } catch (error) {
      errors.push(error);
    }
    try {
      await chmod(trustRootPath, 0o600).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      errors.push(error);
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, "Kernel test fixture cleanup failed");
    }
  };

  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      if (kernel.exitCode !== null || Date.now() >= deadline) {
        throw new Error(`ipab-kernel failed to start: ${diagnostic}`);
      }
      try {
        await client.kernel.ping();
        break;
      } catch {
        await delay(100);
      }
    }

    const info = await client.kernel.inspect();
    if (info.abiVersion !== "1.0.0") {
      throw new Error(
        `Expected ipab-kernel ABI 1.0.0, received "${info.abiVersion}"`,
      );
    }

    const authority = await client.trust.inspect();
    const trustRoot = authority.root;
    const roster = signCompactJws(
      { alg: "EdDSA", kid: trustRoot, typ: "ipab-roster-v1+jws" },
      {
        root: trustRoot,
        generation: "1",
        epoch: "1",
        members: [{ deviceId: info.deviceId, key: deviceIdentity.publicJwk }],
      },
      coldRoot.privateKey,
    );
    await client.trust.install({ roster });

    const uploadCar = async (carPath: string): Promise<string> => {
      const bytes = await readFile(carPath);
      const receipt = await client.uploadCar(bytes);
      return receipt.cid;
    };

    const approveApp = async (
      appCid: string,
    ): Promise<{ initialTrusted: boolean }> => {
      const before = await client.trust.evaluate({
        appCid,
        deviceId: info.deviceId,
      });
      if (before.trusted) {
        return { initialTrusted: true };
      }
      decisionCounter += 1;
      const decision = signCompactJws(
        {
          alg: "EdDSA",
          kid: deviceIdentity.keyId,
          typ: "ipab-decision-v1+jws",
        },
        {
          root: trustRoot,
          epoch: before.epoch,
          appCid,
          deviceId: info.deviceId,
          action: "approve",
          counter: String(decisionCounter),
          barrier: before.barrier,
        },
        deviceIdentity.privateKey,
      );
      await client.trust.apply({ decision });
      const after = await client.trust.evaluate({
        appCid,
        deviceId: info.deviceId,
      });
      if (!after.trusted) {
        throw new Error(`Failed to approve app ${appCid} in trust database`);
      }
      return { initialTrusted: false };
    };

    const startMcpSession = async (
      appCid: string,
      argv: string[] = [],
      options: StartMcpSessionOptions = {},
    ): Promise<McpKernelSession> => {
      const snapshot = await client.session.start({ appCid, argv });
      const sessionId = snapshot.process.sessionId;
      if (options.expectExit === "killed") {
        killedSessions.add(sessionId);
      } else {
        startedSessions.add(sessionId);
      }
      let nextId = 1;
      let maxRequestBytes = 0;
      let maxResponseBytes = 0;

      const request = async (
        method: string,
        params?: Record<string, unknown>,
      ): Promise<unknown> => {
        const id = nextId++;
        const raw = TEXT_ENCODER.encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method,
            ...(params !== undefined ? { params } : {}),
          }),
        );
        if (raw.byteLength > maxRequestBytes) {
          maxRequestBytes = raw.byteLength;
        }
        if (raw.byteLength > MAX_PAYLOAD_BYTES) {
          throw new Error(
            `JSON-RPC request "${method}" (${String(raw.byteLength)} bytes) exceeds ${String(MAX_PAYLOAD_BYTES)} bytes`,
          );
        }
        const reply = await client.session.request({
          sessionId,
          payload: encodePayloadBytes(raw),
          timeoutMilliseconds: 30_000,
        });
        const decoded = decodePayloadBytes(reply);
        if (decoded.byteLength > maxResponseBytes) {
          maxResponseBytes = decoded.byteLength;
        }
        if (decoded.byteLength > MAX_PAYLOAD_BYTES) {
          throw new Error(
            `JSON-RPC response for "${method}" (${String(decoded.byteLength)} bytes) exceeds ${String(MAX_PAYLOAD_BYTES)} bytes`,
          );
        }
        const parsed = JSON.parse(TEXT_DECODER.decode(decoded)) as {
          result?: unknown;
          error?: { code?: number; message?: string };
        };
        if (parsed.error) {
          throw new Error(
            `MCP JSON-RPC error (${String(parsed.error.code ?? -1)}): ${parsed.error.message ?? "unknown"}`,
          );
        }
        return parsed.result;
      };

      const notify = async (
        method: string,
        params?: Record<string, unknown>,
      ): Promise<void> => {
        const raw = TEXT_ENCODER.encode(
          JSON.stringify({
            jsonrpc: "2.0",
            method,
            ...(params !== undefined ? { params } : {}),
          }),
        );
        await client.session.notify({
          sessionId,
          payload: encodePayloadBytes(raw),
        });
      };

      return {
        sessionId,
        get maxRequestBytes() {
          return maxRequestBytes;
        },
        get maxResponseBytes() {
          return maxResponseBytes;
        },
        request,
        notify,
        async initialize() {
          const result = await request("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {
              extensions: {
                "io.modelcontextprotocol/ui": {
                  mimeTypes: ["text/html;profile=mcp-app"],
                },
              },
            },
            clientInfo: { name: "ipab-apps-kernel-e2e", version: "1.0.0" },
          });
          await notify("notifications/initialized");
          return result;
        },
        async listTools() {
          const res = (await request("tools/list", {})) as {
            tools: Array<{ name: string; description?: string }>;
          };
          return res.tools;
        },
        async callTool(name, args = {}) {
          return (await request("tools/call", {
            name,
            arguments: args,
          })) as McpToolCallResult;
        },
        async listResources() {
          const res = (await request("resources/list", {})) as {
            resources: Array<{ uri: string; mimeType?: string }>;
          };
          return res.resources;
        },
        async readResource(uri) {
          return (await request("resources/read", {
            uri,
          })) as McpResourceReadResult;
        },
        async stop() {
          if (killedSessions.has(sessionId)) {
            throw new Error(
              `Session ${sessionId} is registered as an explicit kill target; do not call stop()`,
            );
          }
          await stopManagedSession(sessionId);
        },
      };
    };

    return {
      root,
      stateDir,
      client,
      info,
      trustRoot,
      publicJwk: coldRoot.publicJwk,
      uploadCar,
      approveApp,
      startMcpSession,
      waitForSessionExit: (sessionId, options) =>
        waitForSessionExit(client.session, sessionId, options),
      close,
    };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Kernel test fixture setup and cleanup failed",
        { cause: cleanupError },
      );
    }
    throw error;
  }
}
