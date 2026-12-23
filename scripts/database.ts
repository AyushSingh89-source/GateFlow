import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { Client } from "pg";
import { config } from "../packages/config/index.ts";
const db = new Client(
  process.env.DB_INIT
    ? {
        host: "postgres",
        user: "gateflow",
        database: "gateflow",
        password: process.env.POSTGRES_PASSWORD,
      }
    : config().pg,
);
await db.connect();
try {
  await db.query("begin");
  await db.query("select pg_advisory_xact_lock(771302)");
  await db.query(
    "create table if not exists schema_migrations(filename text primary key,digest text not null)",
  );
  for (const file of readdirSync("database/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync("database/migrations/" + file, "utf8").replaceAll(
      "\r\n",
      "\n",
    );
    const digest = createHash("sha256").update(sql).digest("hex");
    const prior = await db.query(
      "select digest from schema_migrations where filename=$1",
      [file],
    );
    if (prior.rowCount) {
      if (prior.rows[0].digest !== digest)
        throw Error("Migration modified: " + file);
      continue;
    }
    await db.query(sql);
    await db.query("insert into schema_migrations values($1,$2)", [
      file,
      digest,
    ]);
    console.log("Applied", file);
  }
  if (process.argv.includes("--seed"))
    await db.query(readFileSync("database/seeds/demo.sql", "utf8"));
  if (process.env.DB_INIT) {
    const pw = process.env.APP_PASSWORD;
    if (!pw || !/^[a-f0-9]{64}$/.test(pw)) throw Error("Invalid app password");
    if (
      !(await db.query("select 1 from pg_roles where rolname='gf_runtime'"))
        .rowCount
    )
      await db.query("create role gf_runtime login");
    await db.query("alter role gf_runtime password '" + pw + "'");
    await db.query(
      "grant select,insert,delete on request_logs,circuit_breaker_events to gf_runtime;grant select on service_instances to gf_runtime",
    );
    await db.query(
      "grant select on organizations,backend_services,configuration_versions to gf_runtime;grant select,insert on users,organization_members,audit_logs,api_key_routes to gf_runtime;grant select,insert,update on api_routes,api_keys,refresh_tokens to gf_runtime;grant update on configuration_versions to gf_runtime",
    );
  }
  await db.query("commit");
} catch (error) {
  await db.query("rollback");
  throw error;
} finally {
  await db.end();
}
