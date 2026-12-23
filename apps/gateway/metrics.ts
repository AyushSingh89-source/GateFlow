import {
  Registry,
  Counter,
  Histogram,
  Gauge,
  collectDefaultMetrics,
} from "prom-client";
import { createServer } from "node:http";
import type { Pool } from "pg";
import { history, type Outcome } from "./history.ts";
import type { monitor } from "./console.ts";
import { services } from "./routes.ts";
export function telemetry(
  db: Pool,
  historyPool: Pool,
  gateway: string,
  days: number,
  snapshot: ReturnType<typeof monitor>["snapshot"],
) {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const registers = [registry];
  function counter(name: string, help: string, labelNames: string[] = []) {
    return new Counter({
      name: "gateflow_" + name,
      help,
      labelNames,
      registers,
    });
  }
  function gauge(name: string, help: string, labelNames: string[] = []) {
    return new Gauge({ name: "gateflow_" + name, help, labelNames, registers });
  }
  function histogram(name: string, help: string, labelNames: string[] = []) {
    return new Histogram({
      name: "gateflow_" + name + "_seconds",
      help,
      labelNames,
      registers,
      buckets: [
        0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
        30, 60,
      ],
    });
  }
  const total = counter(
    "requests_total",
    "Completed API calls including cancellations",
    ["service", "code"],
  );
  const duration = histogram("request_duration", "End-to-end API latency", [
    "service",
  ]);
  const backend = histogram(
    "upstream_duration",
    "Dispatch to completion including streaming",
    ["backend"],
  );
  const cache = counter("cache_total", "Cache decisions", ["result"]);
  const transitions = counter(
    "breaker_transitions_total",
    "Circuit transitions",
    ["backend", "state"],
  );
  const dropped = counter(
    "history_dropped_total",
    "Events lost to storage errors or overflow",
  );
  const queue = gauge("history_pending", "Queued history events");
  const active = gauge("in_flight", "Active API requests");
  const health = gauge("backend_available", "One when closed and eligible", [
    "backend",
  ]);
  const circuit = gauge("circuit_state", "Closed 0, half-open 1, open 2", [
    "backend",
  ]);
  const load = gauge("backend_active", "Active upstream calls", ["backend"]);
  const redis = gauge("redis_ready", "Redis connection ready");
  const pg = gauge("postgres_connections", "Postgres pool size");
  const waiting = gauge("postgres_waiting", "Waiting Postgres clients");
  const admission = histogram(
    "admission_duration",
    "Shared admission time including queue waits",
  );
  const failed = counter(
    "admission_errors_total",
    "Admission failures or fail-open bypasses",
  );
  const latency = histogram(
    "redis_eval_duration",
    "Quota script round trip excluding queue reservations",
  );
  const writer = history(historyPool, gateway, days, (n) => dropped.inc(n));
  const http = createServer(async (req, res) => {
    if (req.method !== "GET" || req.url !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    try {
      const current = snapshot(true);
      redis.set(Number(current.redis));
      pg.set(db.totalCount);
      waiting.set(db.waitingCount);
      queue.set(writer.depth());
      for (const group of current.services)
        for (const node of group.nodes) {
          const labels = { backend: node.name };
          health.set(labels, Number(!node.drained && node.state === "CLOSED"));
          load.set(labels, node.active);
          circuit.set(
            labels,
            node.state === "CLOSED" ? 0 : node.state === "HALF_OPEN" ? 1 : 2,
          );
        }
      res.setHeader("content-type", registry.contentType);
      res.end(await registry.metrics());
    } catch {
      res.writeHead(503).end();
    }
  });
  return {
    observeRedis: (ms: number) => latency.observe(ms / 1000),
    http,
    registry,
    active,
    admission,
    failed,
    complete(event: Outcome, service?: string) {
      const group = services.find((s) => s === service) ?? "unmatched";
      total.inc({ service: group, code: String(event.status) });
      duration.observe({ service: group }, event.ms / 1000);
      if (event.instance && event.upstreamMs !== undefined)
        backend.observe({ backend: event.instance }, event.upstreamMs / 1000);
      if (event.cache) cache.inc({ result: event.cache });
      writer.push(event);
    },
    transition(event: object) {
      if (
        "from" in event &&
        "to" in event &&
        "instance" in event &&
        "failures" in event
      ) {
        const item = {
          instance: String(event.instance),
          from: String(event.from),
          to: String(event.to),
          failures: Number(event.failures),
        };
        transitions.inc({ backend: item.instance, state: item.to });
        writer.push(item);
      }
    },
    async close() {
      http.close();
      await writer.close();
    },
  };
}
