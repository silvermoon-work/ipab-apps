import { z } from "zod";

export const IPAB_STATIC_CHANNEL_NAME = "ipab.static" as const;

const STATIC_ASSETS_BASE_URL_RE =
  /^http:\/\/127\.0\.0\.1:\d+\/ui\/s\/[a-f0-9]{48}\/a\/[a-f0-9]{32}\/$/;

export interface StaticChannelLike {
  readonly closed: boolean;
  send(message: Readonly<Record<string, unknown>>): Promise<void>;
  onMessage(
    listener: (message: Readonly<Record<string, unknown>>) => void,
  ): () => void;
  onClose(listener: (reason?: string) => void): () => void;
  close(reason?: string): Promise<void>;
}

export interface StaticChannelHostLike {
  readonly capabilities?: ReadonlySet<string>;
  openChannel(
    name: string,
    options?: {
      readonly metadata?: Readonly<Record<string, unknown>>;
      readonly signal?: AbortSignal;
    },
  ): Promise<StaticChannelLike>;
}

export interface StaticAssetsMount {
  readonly mountId: string;
  readonly baseUrl: string;
  close(): Promise<void>;
}

const registerResultSchema = z
  .object({
    mountId: z.string().regex(/^[a-f0-9]{32}$/),
    mode: z.literal("assets"),
    baseUrl: z.string().regex(STATIC_ASSETS_BASE_URL_RE),
  })
  .loose();

const rpcResponseSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.number(),
    result: z.unknown().optional(),
    error: z
      .object({
        code: z.number().optional(),
        message: z.string(),
      })
      .loose()
      .optional(),
  })
  .loose();

const activeMounts = new Set<StaticAssetsMount>();

export async function closeStaticAssetsMounts(): Promise<void> {
  const mounts = [...activeMounts];
  activeMounts.clear();
  await Promise.allSettled(mounts.map((mount) => mount.close()));
}

function defaultHostContext(): StaticChannelHostLike | null {
  const candidate = (globalThis as { readonly ipab?: unknown }).ipab;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    !("openChannel" in candidate) ||
    typeof candidate.openChannel !== "function"
  ) {
    return null;
  }
  return candidate as StaticChannelHostLike;
}

export async function tryMountStaticAssets(
  bundleCid: string,
  options: {
    readonly context?: StaticChannelHostLike | null;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  } = {},
): Promise<StaticAssetsMount | null> {
  options.signal?.throwIfAborted();
  const context =
    options.context !== undefined ? options.context : defaultHostContext();
  if (!context) return null;
  if (context.capabilities && !context.capabilities.has("channels")) {
    return null;
  }

  let channel: StaticChannelLike;
  try {
    channel = await context.openChannel(IPAB_STATIC_CHANNEL_NAME, {
      metadata: { modes: ["assets"] },
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error("Static assets mount aborted.");
    }
    return null;
  }

  const requestId = 1;
  const timeoutMs = options.timeoutMs ?? 5_000;
  let unsubMessage = () => {};
  let unsubClose = () => {};
  let onAbort = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const result = await new Promise<z.infer<typeof registerResultSchema>>(
      (resolve, reject) => {
        unsubMessage = channel.onMessage((raw) => {
          const parsed = rpcResponseSchema.safeParse(raw);
          if (!parsed.success || parsed.data.id !== requestId) return;
          if (parsed.data.error) {
            reject(new Error(parsed.data.error.message));
            return;
          }
          const validated = registerResultSchema.safeParse(parsed.data.result);
          if (!validated.success) {
            reject(new Error("Invalid static.register response from host."));
            return;
          }
          resolve(validated.data);
        });
        unsubClose = channel.onClose((reason) => {
          reject(
            new Error(reason ?? "ipab.static channel closed before register."),
          );
        });
        onAbort = () => {
          reject(
            options.signal?.reason instanceof Error
              ? options.signal.reason
              : new Error("Static assets mount aborted."),
          );
        };
        options.signal?.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => {
          reject(new Error("static.register timed out."));
        }, timeoutMs);

        if (options.signal?.aborted) {
          onAbort();
          return;
        }
        if (channel.closed) {
          reject(new Error("ipab.static channel is already closed."));
          return;
        }

        void channel
          .send({
            jsonrpc: "2.0",
            id: requestId,
            method: "static.register",
            params: {
              cid: bundleCid,
              mode: "assets",
              excludeControlFiles: true,
              excludeManifestEntry: true,
            },
          })
          .catch(reject);
      },
    );

    const mount: StaticAssetsMount = {
      mountId: result.mountId,
      baseUrl: result.baseUrl,
      async close() {
        activeMounts.delete(mount);
        if (!channel.closed) {
          await channel.close("Web App session closed.");
        }
      },
    };
    activeMounts.add(mount);
    return mount;
  } catch (error) {
    await channel.close("static.register failed.").catch(() => {});
    if (options.signal?.aborted) {
      throw error;
    }
    return null;
  } finally {
    unsubMessage();
    unsubClose();
    options.signal?.removeEventListener("abort", onAbort);
    clearTimeout(timer);
  }
}

export function encodeStaticAssetUrl(baseUrl: string, relPath: string): string {
  return (
    baseUrl +
    relPath
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/")
  );
}
