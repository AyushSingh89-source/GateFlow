import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { test, expect } from "vitest";
import { config } from "../packages/config/index.ts";
import { prune, history } from "../apps/gateway/history.ts";
test("retention removes only expired history in bounded batches", async () => {
  const db = new Pool({
    ...config().pg,
    max: 1,
    options: "-c search_path=pg_temp",
  });
  try {
    for (const t of ["request_logs", "circuit_breaker_events"]) {
      await db.query(
        "create temp table " +
          t +
          "(id serial primary key,created_at timestamptz)",
      );
      await db.query(
        "insert into " +
          t +
          "(created_at) select now()-interval '9 days' from generate_series(1,1001)",
      );
      await db.query("insert into " + t + "(created_at) values(now())");
    }
    await prune(db, 7);
    expect((await db.query("select * from request_logs")).rowCount).toBe(2);
    await prune(db, 7);
    expect(
      (await db.query("select * from circuit_breaker_events")).rowCount,
    ).toBe(1);
  } finally {
    await db.end();
  }
});
test("writer drains at shutdown and stores safe fields", async () => {
  const db = new Pool({ ...config().pg, max: 1 });
  const id = randomUUID();
  let dropped = 0;
  const writer = history(db, "test", 7, (n) => (dropped += n));
  writer.push({
    id,
    status: 200,
    ms: 3,
    method: "GET",
    instance: "users",
    upstreamMs: 2,
  });
  await writer.close();
  try {
    expect(dropped).toBe(0);
    expect(
      (
        await db.query(
          "select gateway_id,upstream_ms,instance_id from request_logs where request_id=$1",
          [id],
        )
      ).rows[0],
    ).toMatchObject({
      gateway_id: "test",
      upstream_ms: 2,
      instance_id: expect.any(String),
    });
  } finally {
    await db.query("delete from request_logs where request_id=$1", [id]);
    await db.end();
  }
});
