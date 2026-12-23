import { test, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { execFileSync } from "node:child_process";
import { config } from "../packages/config/index.ts";
const a = "http://127.0.0.1:8080",
  b = process.env.TEST_REPLICA === "yes" ? "http://127.0.0.1:8081" : a;
test("administration, identity, grants and revocation", async () => {
  const db = new Client(config().pg);
  await db.connect();
  const run = randomUUID(),
    prefix = "/api/v1/test-" + run;
  const admin = { email: run + "@example.invalid", password: randomUUID() };
  const dev = {
    email: "dev-" + run + "@example.invalid",
    password: randomUUID(),
  };
  const emails = [admin.email, dev.email];
  async function call(
    path: string,
    body?: unknown,
    bearer?: string,
    method = body ? "POST" : "GET",
    cookie?: string,
    host = a,
  ) {
    return fetch(host + "/control/v1/" + path, {
      method,
      headers: {
        "content-type": "application/json",
        "x-gateflow": "1",
        ...(bearer ? { authorization: "Bearer " + bearer } : {}),
        ...(cookie ? { cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  const data = (token: string, key = false, path = prefix) =>
    fetch(b + path, {
      headers: key
        ? { "x-api-key": token }
        : { authorization: "Bearer " + token },
    });
  try {
    expect((await call("routes")).status).toBe(401);
    expect(
      (await call("auth/register", { ...admin, role: "admin" })).status,
    ).toBe(400);
    for (const person of [admin, dev])
      expect((await call("auth/register", person)).status).toBe(201);
    expect(
      (await call("auth/login", { ...dev, password: randomUUID() })).status,
    ).toBe(401);
    execFileSync(
      process.execPath,
      ["--import", "tsx", "scripts/promote.ts", admin.email],
      { windowsHide: true },
    );
    const adminLogin = await call("auth/login", admin);
    const adminCookie = adminLogin.headers.get("set-cookie")!.split(";")[0]!;
    const jwt = (await adminLogin.json()).accessToken;
    const login = await call("auth/login", dev);
    expect(login.headers.get("set-cookie")).toContain("HttpOnly");
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const user = (await login.json()).accessToken;
    expect((await call("history", undefined, user)).status).toBe(403);
    expect((await call("analytics", undefined, user)).status).toBe(403);
    expect((await call("history?before=bad", undefined, jwt)).status).toBe(400);
    const route = { prefix, service: "orders", method: "GET" };
    expect((await call("routes", route, user)).status).toBe(403);
    expect(
      (
        await call(
          "routes",
          { ...route, service: "http://unregistered.invalid" },
          jwt,
        )
      ).status,
    ).toBe(400);
    const created = await call("routes", route, jwt);
    expect(created.status).toBe(201);
    const id = (await created.json()).id;
    const other = (
      await (
        await call("routes", { ...route, prefix: prefix + "-other" }, jwt)
      ).json()
    ).id;
    expect((await fetch(b + prefix)).status).toBe(401);
    expect((await data(user + "bad")).status).toBe(401);
    expect((await data(user)).status).toBe(200);
    const issued = await call("keys", { routes: [id], days: 1 }, user);
    expect(issued.status).toBe(201);
    const first = await issued.json();
    expect(
      (await call("settings", { type: "invalidate" }, user, "PATCH")).status,
    ).toBe(403);
    expect((await call("me", undefined, first.key)).status).toBe(401);
    expect(
      (
        await fetch(b + prefix, {
          headers: { authorization: "Bearer " + user, "x-api-key": first.key },
        })
      ).status,
    ).toBe(403);
    const record = (
      await db.query("select key_hash from api_keys where id=$1", [first.id])
    ).rows[0];
    expect(record.key_hash).not.toBe(first.key);
    expect(
      (
        await db.query(
          "select password_hash like '$argon2id$%' as secure from users where email=$1",
          [dev.email],
        )
      ).rows[0].secure,
    ).toBe(true);
    const owned = await (await call("keys", { routes: [id] }, jwt)).json();
    expect((await call("keys/" + owned.id, {}, user, "DELETE")).status).toBe(
      404,
    );
    expect((await call("keys/" + owned.id + "/rotate", {}, user)).status).toBe(
      404,
    );
    const hit = await data(first.key, true);
    expect(hit.status).toBe(200);
    await expect
      .poll(
        async () => {
          const page = await (await call("history", undefined, jwt)).json();
          return page.items?.find(
            (r: { id: string }) => r.id === hit.headers.get("x-request-id"),
          )?.keyId;
        },
        { timeout: 6000 },
      )
      .toBe(first.id);
    const summary = await (await call("analytics", undefined, jwt)).json();
    expect(summary.percentiles).toHaveLength(3);
    expect(
      summary.breakdown.some((r: { keyId: string }) => r.keyId === first.id),
    ).toBe(true);
    expect((await data(first.key, true, prefix + "-other")).status).toBe(401);
    const keys = await (await call("keys", undefined, user)).json();
    expect(keys[0].usage_count).toBe("1");
    expect(keys[0]).not.toHaveProperty("key_hash");
    expect(keys[0]).not.toHaveProperty("key");
    const rotated = await (
      await call("keys/" + first.id + "/rotate", {}, user)
    ).json();
    expect((await data(first.key, true)).status).toBe(401);
    expect((await data(rotated.key, true)).status).toBe(200);
    expect((await call("keys/" + rotated.id, {}, user, "DELETE")).status).toBe(
      204,
    );
    expect((await data(rotated.key, true)).status).toBe(401);
    const expired = await (
      await call("keys", { routes: [other] }, user)
    ).json();
    await db.query(
      "update api_keys set created_at=now()-interval '2 days',expires_at=now()-interval '1 day' where id=$1",
      [expired.id],
    );
    expect((await data(expired.key, true, prefix + "-other")).status).toBe(401);
    expect(
      (await call("routes/" + id, { enabled: false }, jwt, "PATCH")).status,
    ).toBe(204);
    expect((await data(user)).status).toBe(404);
    expect((await call("audit", undefined, user)).status).toBe(403);
    expect(
      (await (await call("audit", undefined, jwt)).json()).some(
        (e: { action: string }) => e.action === "key.rotate",
      ),
    ).toBe(true);
    const refreshed = await call(
      "auth/refresh",
      {},
      undefined,
      "POST",
      cookie,
      b,
    );
    expect(refreshed.status).toBe(200);
    const token = (await refreshed.json()).accessToken;
    expect((await call("me", undefined, token)).status).toBe(200);
    expect(
      (await call("auth/refresh", {}, undefined, "POST", cookie)).status,
    ).toBe(401);
    expect((await call("me", undefined, token)).status).toBe(401);
    expect(
      (
        await fetch(a + "/control/v1/auth/logout", {
          method: "POST",
          headers: { cookie: adminCookie, "content-type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(403);
    expect(
      (await call("auth/logout", {}, undefined, "POST", adminCookie, b)).status,
    ).toBe(204);
    expect((await call("me", undefined, jwt)).status).toBe(401);
  } finally {
    await db.query("begin");
    try {
      const users = (
        await db.query("select id from users where email=any($1)", [emails])
      ).rows.map((x) => x.id);
      await db.query(
        "delete from api_key_routes where api_key_id in (select id from api_keys where user_id=any($1))",
        [users],
      );
      await db.query("delete from api_routes where path_pattern=any($1)", [
        [prefix, prefix + "-other"],
      ]);
      await db.query(
        "delete from audit_logs where actor_id=any($1) or (action='operator.promote' and resource_id=any($1))",
        [users],
      );
      for (const table of [
        "refresh_tokens",
        "api_keys",
        "organization_members",
      ])
        await db.query("delete from " + table + " where user_id=any($1)", [
          users,
        ]);
      await db.query("delete from users where id=any($1)", [users]);
      await db.query("commit");
    } finally {
      await db.end();
    }
  }
}, 20000);
