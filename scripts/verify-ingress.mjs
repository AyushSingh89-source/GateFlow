import { chromium } from "@playwright/test";
import { Client } from "pg";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
process.loadEnvFile();
const root = "http://127.0.0.1:8082";
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(root);
  await page
    .locator(".swagger-ui .opblock")
    .first()
    .waitFor({ timeout: 12000 });
  assert.deepEqual(errors, []);
  const spec = await (await fetch(root + "/openapi.json")).json();
  const count = Object.values(spec.paths).reduce(
    (total, verbs) => total + Object.keys(verbs).length,
    0,
  );
  assert.equal(await page.locator(".opblock").count(), count);
  console.log(count, "Swagger operations rendered");
  const ids = [];
  for (let i = 0; i < 8; i++) {
    const r = await fetch(root + "/api/v1/products");
    assert.equal(r.status, 200);
    assert.equal((await r.json()).service, "products");
    ids.push(r.headers.get("x-request-id"));
  }
  assert.equal((await fetch(root + "/control/v1/me")).status, 401);
  const db = new Client({
    host: "127.0.0.1",
    port: Number(process.env.PG_PORT ?? 55432),
    user: "gateflow",
    database: "gateflow",
    password: process.env.POSTGRES_PASSWORD,
  });
  await db.connect();
  try {
    let rows = [];
    for (let i = 0; i < 20; i++) {
      await wait(250);
      rows = (
        await db.query(
          "select gateway_id,count(*)::int as calls from request_logs where request_id=any($1) group by gateway_id",
          [ids],
        )
      ).rows;
      if (rows.reduce((sum, r) => sum + r.calls, 0) === 8) break;
    }
    console.log(rows);
    assert.equal(rows.length, 2);
    assert.equal(
      rows.reduce((sum, r) => sum + r.calls, 0),
      8,
    );
  } finally {
    await db.end();
  }
} finally {
  await browser.close();
}
