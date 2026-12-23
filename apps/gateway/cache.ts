import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { IncomingMessage } from "node:http";
import type { distributed } from "../../packages/rate-limiter/distributed.ts";
type Redis = ReturnType<typeof distributed>["client"];
export const generation = "gf:public:generation";
export function cache(
  client: Redis,
  paths: Record<string, number>,
  namespace = generation,
) {
  const stats = { hits: 0, misses: 0 };
  async function lookup(req: IncomingMessage, service: string, budget: number) {
    const path = req.url!.split("?")[0]!;
    const ttl = paths[path];
    if (
      !ttl ||
      req.method !== "GET" ||
      !client.isReady ||
      budget < 300 ||
      Object.keys(req.headers).some(
        (h) =>
          ![
            "host",
            "connection",
            "user-agent",
            "accept",
            "accept-encoding",
            "accept-language",
            "sec-fetch-mode",
          ].includes(h),
      )
    )
      return;
    const deadline = performance.now() + Math.min(400, budget / 3);
    const version = await client.get(namespace);
    const digest = createHash("sha256")
      .update(
        JSON.stringify([
          version,
          service,
          ttl,
          req.url,
          req.headers["user-agent"],
          req.headers["sec-fetch-mode"],
          req.headers.accept,
          req.headers["accept-language"],
          req.headers["accept-encoding"],
        ]),
      )
      .digest("hex");
    const key = namespace + ":" + digest,
      lock = key + ":lock",
      owner = randomUUID();
    for (;;) {
      const data = await client.get(key);
      if (data !== null) {
        stats.hits++;
        return { body: Buffer.from(data, "base64") };
      }
      if (
        await client.set(lock, owner, { NX: true, PX: Math.ceil(budget) + 500 })
      ) {
        const commit = async (body?: Buffer) => {
          await client
            .eval(
              "if redis.call('get',KEYS[1])==ARGV[1] then if ARGV[2]=='yes' then redis.call('set',KEYS[2],ARGV[3],'EX',ARGV[4]) end return redis.call('del',KEYS[1]) end",
              {
                keys: [lock, key],
                arguments: [
                  owner,
                  body ? "yes" : "no",
                  body?.toString("base64") ?? "",
                  String(ttl),
                ],
              },
            )
            .catch(() => {});
        };
        const raced = await client.get(key);
        if (raced !== null) {
          await commit();
          stats.hits++;
          return { body: Buffer.from(raced, "base64") };
        }
        stats.misses++;
        return { commit };
      }
      if (performance.now() >= deadline) return;
      await sleep(15);
    }
  }
  return { lookup, stats, paths, invalidate: () => client.incr(namespace) };
}
export function capture(
  reply: IncomingMessage,
  commit: (body?: Buffer) => Promise<void>,
) {
  const h = reply.headers;
  if (
    reply.statusCode !== 200 ||
    h["cache-control"] !== "public" ||
    h["content-type"] !== "application/json" ||
    h["set-cookie"] ||
    h.vary ||
    h["content-encoding"] ||
    h["content-range"]
  )
    return;
  let length = 0;
  const parts: Buffer[] = [];
  reply.on("data", (chunk: Buffer) => {
    length += chunk.length;
    if (length <= 65536) parts.push(chunk);
  });
  reply.once("end", () => {
    void commit(
      reply.complete && length <= 65536 ? Buffer.concat(parts) : undefined,
    );
  });
  reply.once("close", () => {
    if (!reply.readableEnded) void commit();
  });
  return true;
}
