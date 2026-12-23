import { createHash } from "node:crypto";
import { get } from "node:http";
import { z } from "zod";
const positive = z.number().int().positive().max(600000);
const breaker = z
  .object({
    threshold: positive.default(3),
    cooldown: positive.default(5000),
    probes: positive.max(10).default(1),
  })
  .strict();
export const config = z
  .object({
    algorithm: z
      .enum(["round_robin", "weighted", "least_connections", "consistent_hash"])
      .default("round_robin"),
    interval: positive.min(100).default(2000),
    connectMs: positive.default(1000),
    primary: breaker.prefault({}),
    secondary: breaker.prefault({}),
    weights: z.tuple([positive, positive]).default([2, 1]),
  })
  .strict();
type Options = z.input<typeof config>;
type Target = { hostname: string; port: number };
function hash(value: string) {
  return createHash("sha256").update(value).digest().readUInt32BE();
}
export function pool(
  targets: Target[],
  options: Options = {},
  log: (event: object) => void = () => {},
  now = () => performance.now(),
) {
  const cfg = config.parse(options);
  const nodes = targets.map((target, i) => ({
    target,
    weight: cfg.weights[i]!,
    score: 0,
    active: 0,
    drained: false,
    failures: 0,
    state: "CLOSED" as "CLOSED" | "OPEN" | "HALF_OPEN",
    until: 0,
    epoch: 0,
    busy: false,
    successes: 0,
    policy: i ? cfg.secondary : cfg.primary,
  }));
  type Node = (typeof nodes)[number];
  const ring = nodes
    .flatMap((node) =>
      Array.from({ length: 128 }, (_, i) => ({
        node,
        point: hash(node.target.hostname + ":" + node.target.port + "#" + i),
      })),
    )
    .sort((a, b) => a.point - b.point);
  let index = 0;
  function transition(n: Node, state: Node["state"]) {
    log({
      instance: n.target.hostname,
      from: n.state,
      to: state,
      failures: n.failures,
    });
    n.state = state;
    n.epoch++;
    n.successes = 0;
    if (state === "OPEN") n.until = now() + n.policy.cooldown;
  }
  function record(n: Node, ok: boolean, epoch: number, probe = false) {
    if (epoch !== n.epoch) return;
    if (!ok) {
      n.failures++;
      log({ instance: n.target.hostname, failures: n.failures, probe });
      if (probe || n.failures >= n.policy.threshold) transition(n, "OPEN");
    } else if (n.state === "HALF_OPEN") {
      if (++n.successes >= n.policy.probes) {
        n.failures = 0;
        transition(n, "CLOSED");
      }
    } else if (!probe) n.failures = 0;
  }
  function check() {
    for (const n of nodes) {
      if (n.busy || n.until > now()) continue;
      if (n.state === "OPEN") transition(n, "HALF_OPEN");
      const epoch = n.epoch;
      n.busy = true;
      const probe = get(
        {
          ...n.target,
          path: "/health",
          agent: false,
          signal: AbortSignal.timeout(cfg.connectMs),
        },
        (r) => {
          r.resume();
          r.once("end", () => finish(r.statusCode === 200));
          r.once("error", () => finish(false));
        },
      );
      let done = false;
      function finish(ok: boolean) {
        if (done) return;
        done = true;
        n.busy = false;
        record(n, ok, epoch, true);
      }
      probe.on("error", () => finish(false));
    }
  }
  function select(key: string) {
    const eligible = nodes.filter((n) => n.state === "CLOSED" && !n.drained);
    if (!eligible.length) return;
    let node = eligible[0]!;
    switch (cfg.algorithm) {
      case "round_robin":
        node = eligible[index++ % eligible.length]!;
        break;
      case "weighted": {
        let total = 0;
        for (const n of eligible) {
          total += n.weight;
          n.score += n.weight;
          if (n.score > node.score) node = n;
        }
        node.score -= total;
        break;
      }
      case "least_connections":
        // Rotate the tie-breaker even when all requests finish between picks.
        node = eligible[index++ % eligible.length]!;
        for (const candidate of eligible)
          if (candidate.active < node.active) node = candidate;
        break;
      case "consistent_hash": {
        const point = hash(key);
        let lo = 0,
          hi = ring.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (ring[mid]!.point < point) lo = mid + 1;
          else hi = mid;
        }
        for (let i = 0; i < ring.length; i++) {
          const item = ring[(lo + i) % ring.length]!;
          if (item.node.state === "CLOSED" && !item.node.drained) {
            node = item.node;
            break;
          }
        }
      }
    }
    const epoch = node.epoch;
    node.active++;
    let finished = false;
    return {
      target: node.target,
      finish(ok?: boolean) {
        if (finished) return;
        finished = true;
        node.active--;
        if (ok !== undefined) record(node, ok, epoch);
      },
    };
  }
  return {
    cfg,
    nodes,
    select,
    check,
    connectMs: cfg.connectMs,
    start: () => setInterval(check, cfg.interval),
  };
}
