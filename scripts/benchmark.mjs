import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
const id = "gfbench" + randomBytes(5).toString("hex");
const env = {
  ...process.env,
  POSTGRES_PASSWORD: randomBytes(32).toString("hex"),
  APP_PASSWORD: randomBytes(32).toString("hex"),
  JWT_SECRET: randomBytes(32).toString("hex"),
};
function docker(...args) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 300000,
  }).trim();
}
function dc(...args) {
  return docker(
    "compose",
    "-p",
    id,
    "-f",
    "compose.yaml",
    "-f",
    "compose.distributed.yaml",
    "-f",
    "compose.bench.yaml",
    "--profile",
    "distributed",
    ...args,
  );
}
const output = {
  started: new Date(),
  cpu: os.cpus()[0].model,
  threads: os.cpus().length,
  os: os.release(),
  ram: os.totalmem(),
  engine: docker(
    "info",
    "--format",
    "{{.ServerVersion}} {{.NCPU}} {{.MemTotal}}",
  ),
  results: [],
};
const save = () =>
  writeFileSync(
    "docs/benchmark-results.json",
    JSON.stringify(output, null, 2) + "\n",
  );
async function configure(
  algorithm = "token",
  strategy = "round_robin",
  ttl = 0,
  strict = false,
) {
  const settings = {
    rateservice: {
      type: "rate",
      scope: "service",
      algorithm,
      quota: strict ? 7 : 100000,
      capacity: strict ? 7 : 100000,
      windowMs: strict ? 86400000 : 60000,
      maxWaitMs: 100,
    },
    balanceproducts: {
      type: "balance",
      service: "products",
      algorithm: strategy,
      weights: [2, 1],
    },
    cache: { type: "cache", seconds: ttl },
  };
  dc(
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    "gateflow",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    "update configuration_versions set version=version+1,dashboard='" +
      JSON.stringify(settings) +
      "'::jsonb",
  );
  await wait(2700);
}
function run(mode, clients = 4) {
  const raw = dc(
    "run",
    "--rm",
    "--no-deps",
    "-T",
    "k6",
    "run",
    "--quiet",
    "--no-usage-report",
    "-e",
    "MODE=" + mode,
    "-e",
    "CLIENTS=" + clients,
    "/bench/local.js",
  );
  const row = JSON.parse(raw.split("RESULT ")[1]);
  console.log(
    row.mode,
    row.vus,
    row.accepted,
    row.rejected,
    row.hits,
    row.primary,
    row.secondary,
    row.rps,
  );
  assert.equal(row.bad, 0);
  assert.equal(row.accepted, mode === "quota" ? 7 : 240);
  if (mode === "quota") assert.equal(row.rejected, 33);
  if (mode === "cached") assert.equal(row.hits, 240);
  if (mode === "weighted") assert.equal(row.primary, 160);
  if (mode === "round_robin") assert.equal(row.primary, 120);
  if (mode === "consistent_hash")
    assert.equal(Math.max(row.primary, row.secondary), 240);
  output.results.push(row);
  save();
}
function probe() {
  return dc(
    "exec",
    "-T",
    "gateway",
    "node",
    "-e",
    "fetch('http://127.0.0.1:9464/metrics').then(r=>r.text()).then(s=>console.log(s.split('\\n').filter(x=>x.startsWith('gateflow_circuit_state{')&&x.includes('products-b')).join('')))",
  );
}
async function until(state) {
  const start = Date.now();
  while (Date.now() - start < 20000) {
    if (probe().endsWith(" " + state)) return Date.now() - start;
    await wait(350);
  }
  throw Error("Recovery timed out");
}
try {
  dc("up", "--build", "--wait", "gateway", "replica");
  output.image = dc("images", "-q", "gateway");
  run("direct", 1);
  run("direct");
  run("single", 1);
  run("round_robin");
  run("dual");
  await configure("token", "round_robin", 60);
  run("cached");
  for (const algorithm of ["fixed", "sliding", "leaky"]) {
    await configure(algorithm);
    run(algorithm);
  }
  for (const strategy of ["weighted", "least_connections", "consistent_hash"]) {
    await configure("token", strategy);
    run(strategy);
  }
  output.redis = dc(
    "exec",
    "-T",
    "gateway",
    "node",
    "-e",
    "Promise.all(['gateway','replica'].map(async host=>{const body=await(await fetch('http://'+host+':9464/metrics')).text();return [host,...body.split('\\n').filter(x=>/^gateflow_redis_eval_duration_seconds_(count|sum) /.test(x))]})).then(x=>console.log(JSON.stringify(x)))",
  );
  await configure();
  dc("stop", "products-b");
  output.excludedMs = await until(2);
  run("offline");
  assert.equal(output.results.at(-1).primary, 240);
  dc("start", "products-b");
  output.recoveredMs = await until(0);
  run("restored");
  assert.equal(output.results.at(-1).primary, 120);
  for (const algorithm of ["fixed", "sliding", "token"]) {
    await configure(algorithm, "round_robin", 0, true);
    run("quota");
    output.results.at(-1).algorithm = algorithm;
  }
  output.finished = new Date();
  save();
} finally {
  dc("down", "--timeout", "5");
}
