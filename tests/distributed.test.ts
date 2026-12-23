import { test, expect, afterEach } from "vitest";
import { distributed } from "../packages/rate-limiter/distributed.ts";
import { config } from "../packages/config/index.ts";
import { randomUUID } from "node:crypto";
import { gateway } from "../apps/gateway/proxy.ts";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
const url = "redis://127.0.0.1:" + config().redisPort;
test.each(["open", "closed"] as const)("HTTP outage: %s", async (mode) => {
  const d = instance([{ scope: "global" }], randomUUID(), mode);
  const target = {
    hostname: "127.0.0.1",
    port: await listen(createServer((_, res) => res.end("ok"))),
  };
  const port = await listen(
    gateway(
      { users: target, orders: target, products: target },
      undefined,
      () => undefined,
      {},
      d.admit,
    ),
  );
  const response = await fetch("http://127.0.0.1:" + port + "/api/v1/users");
  expect(response.status).toBe(mode === "open" ? 200 : 503);
  expect(response.headers.get("ratelimit-status")).toBe(
    mode === "open" ? "bypass" : null,
  );
});
const signal = new AbortController().signal;
const clients: ReturnType<typeof distributed>[] = [];
const servers: Server[] = [];
function instance(
  rules: unknown,
  name = randomUUID(),
  mode: "open" | "closed" = "closed",
) {
  const d = distributed(url, rules, name, mode);
  clients.push(d);
  return d;
}
async function listen(s: Server) {
  servers.push(s);
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  return (s.address() as AddressInfo).port;
}
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.close();
    s.closeAllConnections();
  }
  for (const d of clients.splice(0)) if (d.client.isOpen) d.client.destroy();
});
test.each(["fixed", "sliding", "token", "leaky"])(
  "%s across independent HTTP gateways",
  async (algorithm) => {
    const namespace = randomUUID();
    const rules = [
      {
        scope: "global",
        algorithm,
        quota: 5,
        windowMs: 86400000,
        capacity: 5,
        maxWaitMs: 10,
      },
    ];
    const origin = {
      hostname: "127.0.0.1",
      port: await listen(createServer((_, res) => res.end("ok"))),
    };
    const ports = await Promise.all(
      [0, 1].map(async () => {
        const d = instance(rules, namespace);
        await d.client.connect();
        return listen(
          gateway(
            { users: origin, products: origin, orders: origin },
            undefined,
            () => undefined,
            {},
            d.admit,
          ),
        );
      }),
    );
    const replies = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        fetch("http://127.0.0.1:" + ports[i % 2] + "/api/v1/products"),
      ),
    );
    const expected = algorithm === "leaky" ? 1 : 5;
    expect(replies.filter((r) => r.status === 200)).toHaveLength(expected);
    expect(
      replies.filter(
        (r) => r.status === 429 && Number(r.headers.get("retry-after")) > 0,
      ),
    ).toHaveLength(40 - expected);
    const client = clients[0]!.client;
    const keys = await client.keys("gf:" + namespace + ":*");
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(await client.pTTL(key)).toBeGreaterThan(0);
      await client.del(key);
    }
  },
);
test.each(["user", "organization", "key", "ip", "service", "endpoint"])(
  "%s rejection preserves global quota",
  async (scope) => {
    const d = instance([
      { scope: "global", algorithm: "sliding", quota: 2 },
      { scope, algorithm: "token", capacity: 1, quota: 1 },
    ]);
    await d.client.connect();
    const call = (id: string) => d.admit({ [scope]: id }, signal, 1000);
    expect((await call("A"))?.allowed).toBe(true);
    expect((await call("A"))?.allowed).toBe(false);
    expect((await call("B"))?.allowed).toBe(true);
    expect((await call("C"))?.allowed).toBe(false);
  },
);
test("active override and expired override use Redis time", async () => {
  for (const active of [true, false]) {
    const d = instance([
      {
        scope: "global",
        algorithm: "sliding",
        quota: 1,
        override: {
          start: 0,
          endMs: active ? Date.now() + 60000 : 1,
          quota: 2,
        },
      },
    ]);
    await d.client.connect();
    await d.admit({}, signal, 1000);
    expect((await d.admit({}, signal, 1000))?.allowed).toBe(active);
  }
});
test("closed and open when disconnected, missing identities always fail", async () => {
  const rules = [{ scope: "global" }];
  await expect(instance(rules).admit({}, signal, 1000)).rejects.toThrow();
  expect(
    await instance(rules, randomUUID(), "open").admit({}, signal, 1000),
  ).toBeNull();
  await expect(
    instance([{ scope: "user" }], randomUUID(), "open").admit({}, signal, 1000),
  ).rejects.toThrow("Missing trusted subject");
});
test("shared leaky reservation waits and rejects overflow", async () => {
  const d = instance([
    {
      scope: "global",
      algorithm: "leaky",
      capacity: 1,
      quota: 5,
      windowMs: 1000,
    },
  ]);
  await d.client.connect();
  const take = () => d.admit({}, signal, 1000);
  const start = performance.now();
  await take();
  const pending = take();
  expect((await take())?.allowed).toBe(false);
  expect((await pending)?.allowed).toBe(true);
  expect(performance.now() - start).toBeGreaterThanOrEqual(195);
});
