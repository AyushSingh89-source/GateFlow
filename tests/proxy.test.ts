import { test, expect, beforeAll, afterAll } from "vitest";
import { createServer, request, type Server } from "node:http";
import { once } from "node:events";
import { gateway } from "../apps/gateway/proxy.ts";
import { routes } from "../apps/gateway/routes.ts";
const records: object[] = [];
let cancelled = false;
const fixture = createServer((req, res) => {
  if (req.url?.endsWith("/sink")) {
    req.resume();
    return;
  }
  if (req.url?.endsWith("/hang")) {
    res.on("close", () => (cancelled = true));
    return;
  }
  if (req.url?.endsWith("/drop")) {
    req.socket.destroy();
    return;
  }
  if (req.method === "POST") {
    req.pipe(res);
    return;
  }
  res.writeHead(418, { "x-up": "ok", connection: "x-strip", "x-strip": "bad" });
  res.end(
    JSON.stringify({
      url: req.url,
      headers: req.headers,
      port: req.socket.remotePort,
    }),
  );
});
async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  return addr.port;
}
const table = routes(1500);
test.each(["fixed", "sliding", "token", "leaky"] as const)(
  "%s HTTP quota and service isolation",
  async (algorithm) => {
    const target = {
      hostname: "127.0.0.1",
      port: (fixture.address() as import("node:net").AddressInfo).port,
    };
    const app = gateway(
      { users: target, orders: target, products: target },
      routes(),
      () => undefined,
      { algorithm, quota: 1, capacity: 1, windowMs: 86400000, maxWaitMs: 20 },
    );
    try {
      const url = "http://127.0.0.1:" + (await listen(app)) + "/api/v1/";
      const responses = await Promise.all(
        Array.from({ length: 8 }, () => fetch(url + "users")),
      );
      expect(responses.filter((r) => r.status === 418)).toHaveLength(1);
      for (const r of responses.filter((r) => r.status !== 418)) {
        expect(r.status).toBe(429);
        expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(r.headers.get("ratelimit-limit")).toBe("1");
        expect(r.headers.get("ratelimit-remaining")).toBe("0");
        expect(r.headers.get("ratelimit-reset")).toEqual(
          r.headers.get("retry-after"),
        );
      }
      expect((await fetch(url + "products")).status).toBe(418);
    } finally {
      app.close();
      app.closeAllConnections();
    }
  },
);
let server: Server, base: string;
beforeAll(async () => {
  const target = { hostname: "127.0.0.1", port: await listen(fixture) };
  server = gateway(
    { users: target, products: target, orders: target },
    table,
    (e) => records.push(e),
  );
  base = "http://127.0.0.1:" + (await listen(server)) + "/api/v1";
});
afterAll(() => {
  for (const s of [server, fixture]) {
    s.close();
    s.closeAllConnections();
  }
});
test("preserves raw query, upstream status, end headers and IDs, removes secrets", async () => {
  const res = await fetch(base + "/users/a?q=secret123&q=%2F", {
    headers: {
      authorization: "secret123",
      "x-forwarded-for": "spoof",
      "x-request-id": "fake",
      "x-pass": "yes",
    },
  });
  expect(res.status).toBe(418);
  expect(res.headers.get("x-strip")).toBeNull();
  expect(res.headers.get("x-up")).toBe("ok");
  const body = await res.json();
  expect(body.url).toBe("/api/v1/users/a?q=secret123&q=%2F");
  expect(body.headers["x-pass"]).toBe("yes");
  expect(body.headers.authorization).toBeUndefined();
  expect(body.headers["x-forwarded-for"]).toBeUndefined();
  expect(body.headers["x-request-id"]).toBe(res.headers.get("x-request-id"));
  expect(body.headers["x-request-id"]).not.toBe("fake");
  expect((await (await fetch(base + "/users")).json()).port).toBe(body.port);
  expect(records.length).toBeGreaterThan(0);
  expect(JSON.stringify(records)).not.toContain("secret123");
});
test("reject chunked overrun before upstream response", async () => {
  const req = request(base + "/users/sink", { method: "POST" });
  const received = once(req, "response");
  req.write(Buffer.alloc(1048576));
  req.end("a");
  const [reply] = await received;
  reply.resume();
  expect(reply.statusCode).toBe(413);
});
test("strip connection nominations on requests", async () => {
  const req = request(base + "/orders", {
    headers: { connection: "x-remove", "x-remove": "private" },
  });
  req.end();
  const [reply] = await once(req, "response");
  let body = "";
  for await (const chunk of reply) body += chunk;
  expect(JSON.parse(body).headers["x-remove"]).toBeUndefined();
});
test("streams before upload finishes", async () => {
  const req = request(base + "/products", { method: "POST" });
  req.write("first");
  const [res] = await once(req, "response");
  const [part] = await once(res, "data");
  expect(part.toString()).toBe("first");
  req.end("last");
  await once(res, "end");
});
test("rejects invalid routes and failed connections", async () => {
  expect((await fetch(base + "/usersX")).status).toBe(404);
  expect((await fetch(base + "/users", { method: "DELETE" })).status).toBe(405);
  expect((await fetch(base + "/users/drop")).status).toBe(502);
  expect(
    (
      await fetch(base + "/users", {
        method: "POST",
        body: "a".repeat(1048577),
      })
    ).status,
  ).toBe(413);
});
test("client cancellation closes upstream", async () => {
  cancelled = false;
  const req = request(base + "/users/hang");
  req.on("error", () => {});
  req.end();
  await once(fixture, "request");
  req.destroy();
  await expect.poll(() => cancelled).toBe(true);
});
test("atomic route replacement, allowlist and deadline", async () => {
  const rule = {
    prefix: "/api/v1/new",
    service: "orders",
    methods: ["GET"],
    timeout: 100,
  };
  table.replace([rule]);
  expect(() =>
    table.replace([{ ...rule, service: "http://unregistered.invalid" }]),
  ).toThrow();
  expect((await fetch(base + "/users")).status).toBe(404);
  expect((await fetch(base + "/new/hang")).status).toBe(504);
});
test.each(["users", "orders", "products"])(
  "Compose routes %s",
  async (name) => {
    const url = "http://127.0.0.1:8080/api/v1/" + name;
    const res = await fetch(url + "?a=1&a=2");
    expect(await res.json()).toMatchObject({
      service: name,
      query: [
        ["a", "1"],
        ["a", "2"],
      ],
      requestId: res.headers.get("x-request-id"),
    });
    expect(
      await (await fetch(url, { method: "POST", body: "test" })).text(),
    ).toBe("test");
    expect((await fetch(url + "/missing")).status).toBe(404);
  },
);
