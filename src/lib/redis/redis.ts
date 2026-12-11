import "server-only";

import { createClient } from "redis";

import { env } from "@/lib/env";

type RedisSerializable =
  | string
  | number
  | boolean
  | null
  | undefined
  | Record<string, unknown>
  | Array<unknown>;

type RedisAdapter = {
  get<T = unknown>(key: string): Promise<T | null>;
  set<T = RedisSerializable>(
    key: string,
    value: T,
    options?: { exSeconds?: number },
  ): Promise<void>;
  /** Tulis strict untuk cron: tanpa fallback memori, melempar error bila gagal. */
  setStrict<T = RedisSerializable>(
    key: string,
    value: T,
    options?: { exSeconds?: number },
  ): Promise<void>;
  del(key: string): Promise<void>;
};

type GlobalRedisState = typeof globalThis & {
  __stockgoRedisClient?: Promise<unknown>;
  __stockgoRedisStrictClient?: Promise<unknown>;
  __stockgoRedisMemory?: Map<string, string>;
  __stockgoRedisTcpDownUntil?: number;
};

const globalState = globalThis as GlobalRedisState;
const hasUpstashRest = Boolean(
  env.upstashRedisRestUrl && env.upstashRedisRestToken,
);

/**
 * Jeda sebelum mencoba TCP lagi setelah sebuah command gagal: Redis yang mati
 * tidak boleh membuat setiap request menunggu timeout koneksi.
 */
const TCP_RETRY_COOLDOWN_MS = 30_000;

/** INCR + EXPIRE atomik untuk rate limit (satu perintah, dipakai TCP & Upstash). */
const INCR_WITH_EXPIRE_SCRIPT = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

function isTcpBackendUsable() {
  return (globalState.__stockgoRedisTcpDownUntil ?? 0) <= Date.now();
}

/** Catat kegagalan command TCP, lalu pakai fallback sampai cooldown lewat. */
function markTcpFailure(operation: string, error: unknown) {
  console.error(`Redis TCP ${operation} failed, using fallback cache`, error);
  globalState.__stockgoRedisTcpDownUntil = Date.now() + TCP_RETRY_COOLDOWN_MS;
  // Client dibuat dengan `reconnectStrategy: false`, jadi tidak menyambung ulang
  // sendiri. Buang supaya percobaan berikutnya (setelah cooldown) membuka
  // koneksi baru, bukan memakai client yang sudah mati.
  globalState.__stockgoRedisClient = undefined;
}

if (!globalState.__stockgoRedisMemory) {
  globalState.__stockgoRedisMemory = new Map<string, string>();
}

/** Apakah ada backend Redis nyata (bukan fallback memori instance). */
export function hasRedisBackend(): boolean {
  return Boolean(env.redisUrl) || hasUpstashRest;
}

function serializeValue(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function deserializeValue<T>(value: string): T | string {
  try {
    return JSON.parse(value) as T;
  } catch {
    return value;
  }
}

/** Buat (sekali per proses) koneksi TCP. Tidak melihat cooldown. */
function connectTcpClient() {
  if (!globalState.__stockgoRedisClient) {
    globalState.__stockgoRedisClient = (async () => {
      const url = env.redisUrl;
      if (!url) return null;

      const client = createClient({
        url,
        // Fail fast: tanpa ini node-redis retry selamanya dan `connect()` tidak
        // pernah selesai, sehingga fallback fail-open (dan cron) menggantung.
        socket: { reconnectStrategy: false },
      }) as unknown;

      // client may be an unknown runtime type; log errors safely
      try {
        // bind to runtime methods if available
        const runtimeClient = client as unknown as {
          on?: (event: string, cb: (err: unknown) => void) => void;
          connect?: () => Promise<void>;
        };

        runtimeClient.on?.("error", (error: unknown) => {
          console.error("Redis client error", error);
        });

        if (runtimeClient.connect) {
          await runtimeClient.connect();
        }
      } catch (error) {
        console.error("Failed to connect to Redis", error);
        globalState.__stockgoRedisTcpDownUntil =
          Date.now() + TCP_RETRY_COOLDOWN_MS;
        globalState.__stockgoRedisClient = undefined;
        return null;
      }

      return client;
    })().catch((error) => {
      console.error("Failed to connect to Redis", error);
      globalState.__stockgoRedisTcpDownUntil =
        Date.now() + TCP_RETRY_COOLDOWN_MS;
      globalState.__stockgoRedisClient = undefined;
      return null;
    });
  }

  return globalState.__stockgoRedisClient;
}

async function getRedisClient() {
  if (!env.redisUrl || !isTcpBackendUsable()) {
    return null;
  }

  return connectTcpClient();
}

/**
 * Client TCP untuk penulisan strict (cron): cooldown sengaja diabaikan supaya
 * kegagalan backend benar-benar terlihat, bukan pindah diam-diam ke memori.
 *
 * Memakai client terpisah dengan `reconnectStrategy: false`: dengan strategi
 * default node-redis, `connect()` retry selamanya sehingga cron menggantung
 * (tidak pernah melempar error). Cache dibuang saat gagal agar percobaan
 * berikutnya menyambung ulang tanpa cooldown.
 */
async function getStrictTcpClient() {
  if (!globalState.__stockgoRedisStrictClient) {
    const url = env.redisUrl;

    globalState.__stockgoRedisStrictClient = (async () => {
      if (!url) {
        throw new Error("Redis URL belum dikonfigurasi.");
      }

      const client = createClient({
        url,
        socket: { reconnectStrategy: false },
      }) as unknown;

      const runtimeClient = client as unknown as {
        on?: (event: string, cb: (err: unknown) => void) => void;
        connect?: () => Promise<void>;
      };

      runtimeClient.on?.("error", (error: unknown) => {
        console.error("Redis client error", error);
      });

      if (runtimeClient.connect) {
        await runtimeClient.connect();
      }

      return client;
    })();
  }

  try {
    const client = await globalState.__stockgoRedisStrictClient;

    if (!client) {
      throw new Error("Gagal terhubung ke Redis (TCP).");
    }

    return client;
  } catch (error) {
    globalState.__stockgoRedisStrictClient = undefined;

    throw error instanceof Error
      ? new Error(`Gagal terhubung ke Redis (TCP): ${error.message}`)
      : new Error(`Gagal terhubung ke Redis (TCP): ${String(error)}`);
  }
}


async function runUpstashCommand(command: string[]) {
  if (!hasUpstashRest) {
    return null;
  }

  const response = await fetch(`${env.upstashRedisRestUrl}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.upstashRedisRestToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([command]),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Upstash request failed with status ${response.status}`);
  }

  const json = (await response.json()) as Array<{
    result?: unknown;
    error?: string;
  }>;

  const [first] = json;
  if (first?.error) {
    throw new Error(first.error);
  }

  return first?.result ?? null;
}

export const redis: RedisAdapter = {
  async get<T>(key: string) {
    const client = await getRedisClient();

    if (client) {
      try {
        const runtimeClient = client as unknown as {
          get?: (k: string) => Promise<string | null>;
        };

        if (runtimeClient.get) {
          const value = await runtimeClient.get(key);

          if (value === null) {
            return null;
          }

          return deserializeValue<T>(value) as T;
        }
      } catch (error) {
        markTcpFailure("GET", error);
      }
    }

    if (hasUpstashRest) {
      try {
        const value = await runUpstashCommand(["GET", key]);

        if (value === null) {
          return null;
        }

        return deserializeValue<T>(String(value)) as T;
      } catch (error) {
        console.error(
          "Upstash GET failed, falling back to memory cache",
          error,
        );
      }
    }

    const cached = globalState.__stockgoRedisMemory?.get(key);

    if (cached === undefined) {
      return null;
    }

    return deserializeValue<T>(cached) as T;
  },

  async set<T>(key: string, value: T, options?: { exSeconds?: number }) {
    const serialized = serializeValue(value);
    const client = await getRedisClient();

    if (client) {
      try {
        const runtimeClient = client as unknown as {
          set?: (
            k: string,
            v: string,
            opts?: { EX?: number },
          ) => Promise<unknown>;
        };

        if (runtimeClient.set) {
          if (options?.exSeconds) {
            await runtimeClient.set(key, serialized, { EX: options.exSeconds });
          } else {
            await runtimeClient.set(key, serialized);
          }

          return;
        }
      } catch (error) {
        markTcpFailure("SET", error);
      }
    }

    if (hasUpstashRest) {
      try {
        const command = options?.exSeconds
          ? ["SET", key, serialized, "EX", String(options.exSeconds)]
          : ["SET", key, serialized];

        await runUpstashCommand(command);
        return;
      } catch (error) {
        console.error(
          "Upstash SET failed, falling back to memory cache",
          error,
        );
      }
    }

    globalState.__stockgoRedisMemory?.set(key, serialized);

    if (options?.exSeconds) {
      const timeout = setTimeout(() => {
        globalState.__stockgoRedisMemory?.delete(key);
      }, options.exSeconds * 1000);

      if (typeof timeout.unref === "function") {
        timeout.unref();
      }
    }
  },

  /**
   * Tulis cache strict untuk pipeline cron (`/api/market/update`,
   * `/api/konglo/update`): tanpa fallback memori, tanpa cooldown, dan melempar
   * error bila backend gagal — supaya langkah cron tercatat gagal, bukan "ok".
   * Backend sungguhan tetap dicoba berurutan (TCP → Upstash).
   */
  async setStrict<T>(key: string, value: T, options?: { exSeconds?: number }) {
    const serialized = serializeValue(value);
    let tcpError: unknown = null;

    if (env.redisUrl) {
      try {
        const client = await getStrictTcpClient();
        const runtimeClient = client as unknown as {
          set?: (
            k: string,
            v: string,
            opts?: { EX?: number },
          ) => Promise<unknown>;
        };

        if (!runtimeClient.set) {
          throw new Error("Redis TCP client tidak mendukung SET.");
        }

        if (options?.exSeconds) {
          await runtimeClient.set(key, serialized, { EX: options.exSeconds });
        } else {
          await runtimeClient.set(key, serialized);
        }

        return;
      } catch (error) {
        tcpError = error;
        globalState.__stockgoRedisStrictClient = undefined;
        console.error("Redis TCP SET strict gagal", error);
      }
    }

    if (hasUpstashRest) {
      const command = options?.exSeconds
        ? ["SET", key, serialized, "EX", String(options.exSeconds)]
        : ["SET", key, serialized];

      let result: unknown;

      try {
        result = await runUpstashCommand(command);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Gagal menulis cache cron ke Redis: ${message}`);
      }

      // Upstash bisa membalas HTTP 200 dengan hasil yang bukan "OK"
      // (mis. perintah ditolak / kuota habis) — itu tetap dianggap gagal.
      if (result !== "OK") {
        throw new Error(
          `Gagal menulis cache cron ke Redis: respons tidak valid (${String(result)}).`,
        );
      }

      return;
    }

    if (tcpError) {
      throw tcpError instanceof Error
        ? tcpError
        : new Error(`Gagal menulis cache cron ke Redis: ${String(tcpError)}`);
    }

    throw new Error(
      "Redis belum dikonfigurasi — penulisan cache cron dibatalkan.",
    );
  },

  async del(key: string) {
    const client = await getRedisClient();

    if (client) {
      try {
        const runtimeClient = client as unknown as {
          del?: (k: string) => Promise<unknown>;
        };

        if (runtimeClient.del) {
          await runtimeClient.del(key);
          return;
        }
      } catch (error) {
        markTcpFailure("DEL", error);
      }
    }

    if (hasUpstashRest) {
      try {
        await runUpstashCommand(["DEL", key]);
        return;
      } catch (error) {
        console.error(
          "Upstash DEL failed, falling back to memory cache",
          error,
        );
      }
    }

    globalState.__stockgoRedisMemory?.delete(key);
  },
};

/**
 * INCR + EXPIRE atomik untuk rate limiting (fixed-window counter).
 * Satu perintah Lua di TCP/Upstash supaya key tidak pernah tertinggal tanpa TTL;
 * fallback terakhir: in-memory Map (dev / tanpa Redis).
 */
export async function incrWithExpire(
  key: string,
  seconds: number,
): Promise<number> {
  const client = await getRedisClient();

  if (client) {
    try {
      const runtimeClient = client as unknown as {
        eval?: (
          script: string,
          options: { keys: string[]; arguments: string[] },
        ) => Promise<unknown>;
      };

      if (runtimeClient.eval) {
        const result = await runtimeClient.eval(INCR_WITH_EXPIRE_SCRIPT, {
          keys: [key],
          arguments: [String(seconds)],
        });
        return Number(result ?? 0);
      }
    } catch (error) {
      markTcpFailure("EVAL", error);
    }
  }

  if (hasUpstashRest) {
    try {
      const result = await runUpstashCommand([
        "EVAL",
        INCR_WITH_EXPIRE_SCRIPT,
        "1",
        key,
        String(seconds),
      ]);
      return Number(result ?? 0);
    } catch (error) {
      console.error("Upstash EVAL failed, falling back to memory cache", error);
    }
  }

  const current = Number(globalState.__stockgoRedisMemory?.get(key) ?? "0");
  const next = current + 1;
  globalState.__stockgoRedisMemory?.set(key, String(next));

  if (next === 1) {
    const timeout = setTimeout(() => {
      globalState.__stockgoRedisMemory?.delete(key);
    }, seconds * 1000);

    if (typeof timeout.unref === "function") {
      timeout.unref();
    }
  }

  return next;
}
