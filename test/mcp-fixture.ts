import { execFile, spawn } from "node:child_process";
import {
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
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function mcpFixture(cli: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ipab-mcp-test-")));
  const stateDir = join(root, "state");
  const home = join(root, "home");
  await mkdir(home);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: home,
    XDG_DATA_HOME: home,
    TASK_CONTENT_CONFIG: join(root, "store.json"),
    IPAB_DAEMON_UI_PORT: "0",
  };
  await writeFile(
    env.TASK_CONTENT_CONFIG,
    JSON.stringify({ backend: "local", dataDir: join(root, "blocks") }),
  );
  const daemon = spawn(
    process.execPath,
    [cli, "--state-dir", stateDir, "daemon", "run"],
    { env, stdio: ["ignore", "ignore", "pipe"], shell: false },
  );
  let diagnostic = "";
  daemon.stderr.on("data", (chunk: Buffer) => {
    diagnostic += chunk.toString();
  });
  const exited = new Promise<void>((resolve, reject) => {
    daemon.once("error", reject);
    daemon.once("close", () => {
      resolve();
    });
  });
  const client = new Client(
    { name: "incubator-test", version: "1" },
    {
      capabilities: {
        extensions: {
          "io.modelcontextprotocol/ui": {
            mimeTypes: ["text/html;profile=mcp-app"],
          },
        },
      },
    },
  );
  let endpoint: { url: string; token: string } | undefined;
  const close = async () => {
    const errors: unknown[] = [];
    for (const cleanup of [
      () => client.close(),
      async () => {
        if (
          endpoint &&
          daemon.exitCode === null &&
          daemon.signalCode === null
        ) {
          const deadline = Date.now() + 5_000;
          let response: Response;
          for (;;) {
            response = await fetch(
              new URL("/v1/daemon/shutdown", endpoint.url),
              {
                method: "POST",
                headers: { Authorization: `Bearer ${endpoint.token}` },
                signal: AbortSignal.timeout(5_000),
              },
            );
            if (response.status !== 409 || Date.now() >= deadline) break;
            await delay(100);
          }
          if (!response.ok)
            throw new Error(`Test Daemon shutdown failed: ${response.status}`);
        }
      },
      async () => {
        const deadline = Date.now() + 5_000;
        while (
          daemon.exitCode === null &&
          daemon.signalCode === null &&
          Date.now() < deadline
        )
          await delay(50);
        const forced = daemon.exitCode === null && daemon.signalCode === null;
        if (forced) daemon.kill();
        await exited;
        if (forced) throw new Error("Test Daemon did not stop gracefully");
      },
      () => rm(root, { recursive: true, force: true }),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, "Test Daemon cleanup failed");
  };
  try {
    const deadline = Date.now() + 30_000;
    while (!endpoint) {
      if (daemon.exitCode !== null || Date.now() >= deadline)
        throw new Error(`Test Daemon failed to start: ${diagnostic}`);
      try {
        const value: unknown = JSON.parse(
          await readFile(
            join(stateDir, "swarm-daemon", "endpoint.json"),
            "utf8",
          ),
        );
        if (
          !value ||
          typeof value !== "object" ||
          !("port" in value) ||
          typeof value.port !== "number" ||
          !("token" in value) ||
          typeof value.token !== "string"
        )
          throw new Error("Invalid test Daemon endpoint");
        endpoint = {
          url: `http://127.0.0.1:${value.port}/`,
          token: value.token,
        };
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "ENOENT"
        )
          throw error;
        await delay(50);
      }
    }
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, "--state-dir", stateDir, "mcp"],
      env,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      diagnostic += chunk.toString();
    });
    await client.connect(transport);
    return {
      root,
      client,
      close,
      async command(args: string[]): Promise<unknown> {
        const result = await promisify(execFile)(
          process.execPath,
          [cli, "--state-dir", stateDir, "--json", ...args],
          { env, timeout: 30_000 },
        );
        return JSON.parse(result.stdout) as unknown;
      },
    };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Test Daemon setup and cleanup failed",
        { cause: cleanupError },
      );
    }
    throw error;
  }
}
