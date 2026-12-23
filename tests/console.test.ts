import { test, expect } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { config } from "../packages/config/index.ts";
import { monitor } from "../apps/gateway/console.ts";
import { pool } from "../apps/gateway/pool.ts";
import { cache } from "../apps/gateway/cache.ts";
import { distributed } from "../packages/rate-limiter/distributed.ts";

test("dashboard configuration reconciles across two runtimes", async () => {
  const env = config(),
    db = new Pool({ ...env.pg, max: 1, options: "-c search_path=pg_temp" });
  const actor = {
    role: "admin" as const,
    user: randomUUID(),
    org: randomUUID(),
  };
  const url = "redis://127.0.0.1:" + env.redisPort;
  function runtime() {
    const limiter = distributed(url, [{ scope: "service" }], actor.org);
    const dashboard = monitor(db, limiter);
    const store = cache(limiter.client, {}, "test:" + actor.org);
    const create = () =>
      pool([
        { hostname: "a", port: 4001 },
        { hostname: "b", port: 4001 },
      ]);
    const groups = { products: create(), orders: create(), users: create() };
    clearInterval(dashboard.attach(groups, store));
    return { dashboard, groups, limiter, store };
  }
  const a = runtime(),
    b = runtime();
  try {
    await db.query(
      "create temporary table organizations(id uuid,slug text);create temporary table configuration_versions(organization_id uuid,version bigint,dashboard jsonb,updated_at timestamptz);create temporary table audit_logs(organization_id uuid,actor_id uuid,action text,resource_id uuid)",
    );
    await db.query("insert into organizations values($1,'local-demo')", [
      actor.org,
    ]);
    await db.query(
      "insert into configuration_versions values($1,1,'{}',now())",
      [actor.org],
    );
    await a.dashboard.save(actor, {
      type: "balance",
      service: "users",
      algorithm: "weighted",
      weights: [3, 2],
    });
    await a.dashboard.save(actor, {
      type: "drain",
      service: "users",
      index: 0,
    });
    await a.dashboard.save(actor, {
      type: "rate",
      scope: "service",
      algorithm: "fixed",
      quota: 17,
    });
    await a.dashboard.save(actor, { type: "cache", seconds: 9 });
    await b.dashboard.sync();
    expect(b.groups.users.cfg.algorithm).toBe("weighted");
    expect(b.groups.users.select("")?.target.hostname).toBe("b");
    expect(b.dashboard.snapshot(true).ttl).toBe(9);
    expect(b.limiter.policies()[0]?.quota).toBe(17);
    await b.dashboard.save(actor, {
      type: "drain",
      service: "users",
      index: -1,
    });
    await a.dashboard.sync();
    expect(a.groups.users.nodes[0]?.drained).toBe(false);
    expect((await db.query("select * from audit_logs")).rowCount).toBe(5);
    await expect(
      a.dashboard.save(actor, { type: "cache", seconds: -1 }),
    ).rejects.toThrow();
  } finally {
    await db.end();
  }
}, 15000);
