import { test, expect } from "vitest";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createClient } from "redis";
import { randomUUID } from "node:crypto";
import { pool } from "../apps/gateway/pool.ts";
import { cache } from "../apps/gateway/cache.ts";
import { gateway } from "../apps/gateway/proxy.ts";
import { config } from "../packages/config/index.ts";
const targets = ["a", "b"].map((hostname) => ({ hostname, port: 4001 }));
test("least connections distributes successive idle arrivals", () => {
  const group = pool(targets, { algorithm: "least_connections" });
  const picks = Array.from({ length: 20 }, () => {
    const lease = group.select("")!;
    lease.finish(true);
    return lease.target.hostname;
  });
  expect(picks.filter((n) => n === "a")).toHaveLength(10);
});
test("rotation and smooth 2:1 weights", () => {
  for (const algorithm of ["round_robin", "weighted"] as const) {
    const group = pool(targets, { algorithm });
    const result = Array.from({ length: 6 }, () => {
      const lease = group.select("")!;
      lease.finish(true);
      return lease.target.hostname;
    }).join("");
    expect(result).toBe(algorithm === "weighted" ? "abaaba" : "ababab");
  }
});
test("least connections releases once on cancellation", () => {
  const group = pool(targets, { algorithm: "least_connections" });
  const a = group.select("")!;
  expect(group.select("")!.target.hostname).toBe("b");
  a.finish();
  a.finish();
  expect(group.nodes[0]!.active).toBe(0);
  expect(group.select("")!.target.hostname).toBe("a");
});
test("hash affinity survives unrelated removal, stale completion cannot close open circuit", () => {
  const group = pool(targets, {
    algorithm: "consistent_hash",
    primary: { threshold: 1 },
    secondary: { threshold: 1 },
  });
  const first = group.select("client")!;
  const stale = group.select("client")!;
  expect(first.target).toBe(stale.target);
  first.finish(false);
  stale.finish(true);
  expect(group.select("client")!.target).not.toBe(first.target);
});
async function listen(s: Server) {
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return (s.address() as AddressInfo).port;
}
test("cooldown, one in-flight probe and recovery", async () => {
  let now = 0,
    calls = 0;
  const s = createServer((_, res) => {
    calls++;
    res.end("ok");
  });
  try {
    const group = pool(
      [{ hostname: "127.0.0.1", port: await listen(s) }],
      { primary: { threshold: 2, cooldown: 20, probes: 2 } },
      () => {},
      () => now,
    );
    group.select("")!.finish(false);
    group.select("")!.finish(false);
    group.check();
    expect(group.select("")).toBeUndefined();
    now = 20;
    group.check();
    group.check();
    expect(group.nodes[0]!.state).toBe("HALF_OPEN");
    await expect.poll(() => group.nodes[0]!.successes).toBe(1);
    expect(calls).toBe(1);
    group.check();
    await expect.poll(() => group.nodes[0]!.state).toBe("CLOSED");
  } finally {
    s.close();
  }
});
test("real Redis coalescing, variants, exclusions, invalidation and TTL", async () => {
  const redis = createClient({
    socket: { host: "127.0.0.1", port: config().redisPort },
  });
  await redis.connect();
  const ns = "test:" + randomUUID();
  let calls = 0;
  const origin = createServer((req, res) => {
    calls++;
    res.setHeader("content-type", "application/json");
    res.setHeader(
      "cache-control",
      req.url?.includes("private") ? "private" : "public",
    );
    if (req.url?.includes("cookie")) res.setHeader("set-cookie", "x=1");
    if (req.url?.includes("vary")) res.setHeader("vary", "*");
    setTimeout(() => res.end(JSON.stringify({ calls })), 20);
  });
  const target = { hostname: "127.0.0.1", port: await listen(origin) };
  const registry = { users: target, orders: target, products: target };
  const path = "/api/v1/products/catalog";
  const store = cache(redis, { [path]: 1 }, ns);
  const apps = [0, 1].map(() =>
    gateway(registry, undefined, () => {}, {}, undefined, { store }),
  );
  try {
    const urls = await Promise.all(
      apps.map(async (app) => "http://127.0.0.1:" + (await listen(app)) + path),
    );
    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, i) => fetch(urls[i % 2]!)),
    );
    expect(calls).toBe(1);
    expect(
      responses.filter((r) => r.headers.get("x-cache") === "HIT"),
    ).toHaveLength(7);
    const get = async (query = "", headers = {}) =>
      (await fetch(urls[0] + query, { headers })).headers.get("x-cache");
    for (const name of [
      "authorization",
      "cookie",
      "x-api-key",
      "x-tenant-id",
      "range",
    ])
      expect(await get("", { [name]: "secret" })).toBe("BYPASS");
    expect(await get("?variant")).toBe("MISS");
    expect(await get("", { "accept-language": "fr" })).toBe("MISS");
    for (const q of ["?private", "?cookie", "?vary"]) {
      await get(q);
      expect(await get(q)).not.toBe("HIT");
    }
    await store.invalidate();
    expect(await get()).toBe("MISS");
    expect(await get()).toBe("HIT");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await get()).toBe("MISS");
  } finally {
    for (const s of [...apps, origin]) {
      s.close();
      s.closeAllConnections();
    }
    await redis.del(ns);
    redis.destroy();
  }
}, 12000);
test("passive 5xx opens the only circuit and never replays POST", async () => {
  let attempts = 0;
  const backend = createServer((_, res) => {
    attempts++;
    res.writeHead(500);
    res.end();
  });
  const target = { hostname: "127.0.0.1", port: await listen(backend) };
  const app = gateway(
    { users: target, orders: target, products: target },
    undefined,
    () => {},
    {},
    undefined,
    { options: { orders: { primary: { threshold: 1 }, interval: 60000 } } },
  );
  try {
    const url = "http://127.0.0.1:" + (await listen(app)) + "/api/v1/orders";
    expect((await fetch(url, { method: "POST" })).status).toBe(500);
    expect((await fetch(url, { method: "POST" })).status).toBe(503);
    expect(attempts).toBe(1);
  } finally {
    app.close();
    app.closeAllConnections();
    backend.close();
  }
});
