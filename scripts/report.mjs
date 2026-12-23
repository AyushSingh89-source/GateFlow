import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const load = (file) =>
  JSON.parse(readFileSync("docs/" + file + ".json", "utf8"));
const data = load("benchmark-results");
assert(
  data.finished && data.results.length === 17,
  "Finish the complete matrix before publishing",
);
const labels = {
  direct: "Direct product",
  single: "Single gateway",
  round_robin: "Round robin / token",
  dual: "Two gateways",
  cached: "Warm catalog cache",
  fixed: "Fixed window",
  sliding: "Sliding log",
  leaky: "Leaky bucket",
  weighted: "Weighted 2 to 1",
  least_connections: "Least connections",
  consistent_hash: "Consistent hash",
  offline: "Secondary offline",
  restored: "After recovery",
};
const ms = (x) => x.toFixed(2);
const rows = data.results
  .filter((r) => r.mode !== "quota")
  .map(
    (r) =>
      "| " +
      [
        labels[r.mode],
        r.vus,
        ms(r.rps),
        ms(r["p(50)"]),
        ms(r["p(95)"]),
        ms(r["p(99)"]),
        r.primary + " / " + r.secondary,
        r.hits,
      ].join(" | ") +
      " |",
  );
const redis = JSON.parse(data.redis).map(([name, sum, n]) => {
  const count = Number(n.split(" ")[1]);
  return (
    name +
    " averaged " +
    ms((1000 * Number(sum.split(" ")[1])) / count) +
    " ms over " +
    count +
    " successful calls."
  );
});
const quotas = data.results
  .filter((r) => r.mode === "quota")
  .map(
    (r) =>
      r.algorithm +
      " admitted " +
      r.accepted +
      " and returned " +
      r.rejected +
      " HTTP 429s.",
  );
const report = [
  "# GateFlow local measurements",
  "",
  "Run started " +
    data.started +
    " and finished " +
    data.finished +
    ". See [raw k6 summaries](benchmark-results.json) and the [initial run](benchmark-initial.json).",
  "",
  "## Environment and method",
  "",
  data.cpu +
    ", " +
    data.threads +
    " logical CPUs, " +
    ms(data.ram / 2 ** 30) +
    " GiB RAM. Windows " +
    data.os +
    ". Docker Engine " +
    data.engine.split(" ")[0] +
    " with " +
    ms(Number(data.engine.split(" ")[2]) / 2 ** 30) +
    " GiB available. Other local containers remained running.",
  "",
  "The runner creates an isolated Compose project on internal networks, with temporary PostgreSQL and Redis storage. Both gateway processes stay running. Single sends to one, dual alternates requests between them. k6 1.3.0 runs inside Docker, with redirects and usage reporting disabled. It calls the local product catalog. Each throughput case executes 240 shared iterations, one GET per iteration, a 5 ms pause after each call and a 30 s cap. The cache case primes once before measurement. The other cases disable caching. The admission ceiling is 100,000 per minute, bucket capacity 100,000. Round robin and token bucket apply unless varied. No monitoring UI or Prometheus is required.",
  "",
  "## Observed results",
  "",
  "RPS is completed iterations per elapsed second, including pacing. Percentiles are HTTP durations in milliseconds without pacing. A / B counts backend selections. Cache hits skip both backends. Each case had 240 accepted responses and zero unexpected responses.",
  "",
  "| Case | VUs | RPS | P50 | P95 | P99 | A / B | Hits |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ...rows,
  "",
  "## Quota and recovery checks",
  "",
  "Each strict policy received 40 unpaced requests across two gateways from four virtual users. A fresh limit of seven used a 24-hour interval and capacity seven. " +
    quotas.join(" "),
  "",
  "From completion of the Docker stop command, the next observed OPEN state took " +
    data.excludedMs +
    " ms. After start, the next observed CLOSED state took " +
    data.recoveredMs +
    " ms. These are polling observations including docker exec overhead. Traffic was measured after detection and recovery. No claim is made about requests during those gaps.",
  "",
  "## Admission costs and interpretation",
  "",
  "Redis script round trips before the failure drill, from per-process histogram sums and counts. " +
    redis.join(" ") +
    " These span multiple configurations and include initial script loading.",
  "",
  "The first trial exposed a least-connections tie bias. The original implementation selected the first idle instance every time. The revised implementation rotates ties. Consistent hashing intentionally concentrates this single source IP on one backend. The initial run used an ignored top-level duration option while still enforcing its iteration count. The final run sets the cap on the shared-iterations scenario.",
  "",
  "These are short, single-pass functional measurements on a shared laptop. Scheduling, connection establishment, startup and run order can dominate differences. The direct echo-like service does little work. A Redis lookup can cost more than this origin. A second gateway shares the same CPU, Redis and database, so these results do not establish horizontal scaling, a maximum throughput or an SLA.",
  "",
  "## Reproduce",
  "",
  "From the project root with Docker running, run node scripts/benchmark.mjs then node scripts/report.mjs. The runner uses a random project name and fresh secrets, never accepts a target URL, and removes its test stack on exit. The commands replace the latest local measurement files. Keep a copy before repeating if comparing runs.",
  "",
];
writeFileSync("docs/BENCHMARKS.md", report.join("\n"));
