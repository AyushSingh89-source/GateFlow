import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "pg";
import { config } from "../packages/config/index.ts";
const db = new Client(config().pg);
const prom = "http://127.0.0.1:9090";
async function query(expr: string) {
  const res = await fetch(
    prom + "/api/v1/query?query=" + encodeURIComponent(expr),
  );
  assert.equal(res.status, 200);
  return (await res.json()).data.result as {
    metric: { instance: string };
    value: [number, string];
  }[];
}
const targets = await query('up{job="gateflow"}');
assert.equal(targets.filter((r) => r.value[1] === "1").length, 2);
const expr =
  'sum by(instance)(gateflow_requests_total{service="products",code="200"})';
const before = await query(expr);
const ids: string[] = [];
for (let i = 0; i < 12; i++) {
  const r = await fetch(
    "http://127.0.0.1:" +
      (8080 + (i % 2)) +
      "/api/v1/products/catalog?sample=phase8",
  );
  assert.equal(r.status, 200);
  ids.push(r.headers.get("x-request-id")!);
  await r.text();
  await wait(160);
}
await wait(6200);
const after = await query(expr);
assert.equal(after.length, 2);
for (const r of after) {
  const n =
    Number(r.value[1]) -
    Number(
      before.find((v) => v.metric.instance === r.metric.instance)?.value[1] ??
        0,
    );
  assert(n >= 6);
  console.log(r.metric.instance, "Prometheus increment", n);
}
await db.connect();
try {
  const data = await db.query(
    "select gateway_id,count(*)::int as n from request_logs where request_id=any($1) group by gateway_id",
    [ids],
  );
  assert.equal(data.rowCount, 2);
  for (const r of data.rows) {
    assert.equal(r.n, 6);
    console.log(r.gateway_id, "persisted calls", r.n);
  }
} finally {
  await db.end();
}
const auth =
  "Basic " +
  Buffer.from("admin:" + process.env.GRAFANA_PASSWORD).toString("base64");
for (const path of [
  "/api/dashboards/uid/gateflow-cluster",
  "/api/datasources/uid/gateflow-prom/health",
]) {
  const r = await fetch("http://127.0.0.1:3001" + path, {
    headers: { authorization: auth },
  });
  assert.equal(r.status, 200);
  const result = await r.json();
  if (result.dashboard) {
    for (const panel of result.dashboard.panels)
      for (const target of panel.targets) await query(target.expr);
    console.log(
      result.dashboard.panels.length,
      "Grafana panels, queries validated",
    );
  } else {
    assert.equal(result.status, "OK");
    console.log("Grafana datasource healthy");
  }
}
