import { test, expect } from "vitest";
import { Client } from "pg";
import { createClient } from "redis";
import { config, schema } from "../packages/config/index.ts";
import { randomUUID } from "node:crypto";
const env = config();
test.each([
  {},
  { POSTGRES_PASSWORD: "bad" },
  { ...process.env, PG_PORT: 0 },
  { ...process.env, REDIS_PORT: 65536 },
  { ...process.env, PG_PORT: 5555, REDIS_PORT: 5555 },
])("reject invalid settings", (input) =>
  expect(schema.safeParse(input).success).toBe(false),
);
test("Redis writes expire", async () => {
  const client = createClient({
    socket: {
      host: "127.0.0.1",
      port: env.redisPort,
      reconnectStrategy: false,
    },
  });
  await client.connect();
  try {
    expect(await client.ping()).toBe("PONG");
    const key = "test:" + randomUUID();
    await client.set(key, "ok", { EX: 30 });
    expect(await client.get(key)).toBe("ok");
    expect(await client.ttl(key)).toBeGreaterThan(0);
    await client.del(key);
  } finally {
    client.destroy();
  }
});
test("migrations, indexes, seed and constraints", async () => {
  const db = new Client(env.pg);
  await db.connect();
  try {
    await db.query("begin");
    expect(
      (
        await db.query(
          "select tablename from pg_tables where schemaname='public'",
        )
      ).rowCount,
    ).toBe(20);
    expect(
      (
        await db.query(
          "select indexname from pg_indexes where tablename='request_logs'",
        )
      ).rowCount,
    ).toBeGreaterThanOrEqual(6);
    const services = await db.query(
      "select s.* from backend_services s join organizations o on o.id=s.organization_id where slug='local-demo' order by s.name",
    );
    expect(services.rows.map((s) => s.name)).toEqual([
      "orders",
      "products",
      "users",
    ]);
    const service = services.rows[0];
    const other = (
      await db.query(
        "insert into organizations(name,slug) values('temporary',gen_random_uuid()::text) returning id",
      )
    ).rows[0].id;
    for (const [sql, args, code] of [
      [
        "insert into organizations(name,slug) values ('duplicate','local-demo')",
        [],
        "23505",
      ],
      [
        "insert into api_routes(organization_id,service_id,path_pattern,method) values($1,$2,'/demo','GET')",
        [other, service.id],
        "23503",
      ],
      [
        "insert into service_instances(organization_id,service_id,authorized_target,port,weight) values($1,$2,'demo',4001,0)",
        [service.organization_id, service.id],
        "23514",
      ],
    ] as const) {
      await db.query("savepoint isolated");
      await expect(db.query(sql, [...args])).rejects.toMatchObject({ code });
      await db.query("rollback to isolated");
    }
  } finally {
    await db.query("rollback");
    await db.end();
  }
});
