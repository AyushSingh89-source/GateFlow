import http from "k6/http";
import exec from "k6/execution";
import { Counter } from "k6/metrics";
import { sleep } from "k6";
const mode = __ENV.MODE;
const quota = mode === "quota";
const count = quota ? 40 : 240;
const vus = Number(__ENV.CLIENTS);
if (![1, 4].includes(vus)) throw Error("Unsupported local concurrency");
export const options = {
  scenarios: {
    local: {
      executor: "shared-iterations",
      vus,
      iterations: count,
      maxDuration: "30s",
    },
  },
  maxRedirects: 0,
  summaryTrendStats: ["avg", "p(50)", "p(95)", "p(99)"],
};
const counters = {};
for (const k of [
  "primary",
  "secondary",
  "hits",
  "misses",
  "accepted",
  "rejected",
  "bad",
])
  counters[k] = new Counter(k);
const url = "/api/v1/products/catalog";
function request(host) {
  const r = http.get("http://" + host + url, { timeout: "3s" });
  return r;
}
export function setup() {
  if (mode === "cached" && request("gateway:3000").status !== 200)
    throw Error("Warmup failed");
}
export default function () {
  const host =
    mode === "direct"
      ? "products:4003"
      : (mode === "dual" || quota) && exec.scenario.iterationInTest % 2
        ? "replica:3000"
        : "gateway:3000";
  const r = request(host);
  const limited = r.status === 429 && +r.headers["Retry-After"] > 0;
  const ok = r.status === 200 && r.body.includes('"service":"products"');
  counters.accepted.add(Number(ok));
  counters.rejected.add(Number(limited));
  counters.bad.add(Number(!ok && !(quota && limited)));
  counters.primary.add(Number(r.headers["X-Instance"] === "products"));
  counters.secondary.add(Number(r.headers["X-Instance"] === "products-b"));
  counters.hits.add(Number(r.headers["X-Cache"] === "HIT"));
  counters.misses.add(Number(r.headers["X-Cache"] === "MISS"));
  if (!quota) sleep(0.005);
}
export function handleSummary(data) {
  const result = {
    vus,
    mode,
    rps: data.metrics.iterations.values.rate,
    ...data.metrics.http_req_duration.values,
  };
  for (const name of Object.keys(counters))
    result[name] = data.metrics[name].values.count;
  return { stdout: "RESULT " + JSON.stringify(result) + "\n" };
}
