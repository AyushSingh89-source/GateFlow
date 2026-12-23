import type { Pool } from "pg";
import { z } from "zod";
import { services, type Service } from "./routes.ts";
import { config, type pool } from "./pool.ts";
import type { distributed } from "../../packages/rate-limiter/distributed.ts";
import type { cache } from "./cache.ts";
import { policy } from "../../packages/rate-limiter/index.ts";
import { transaction, audit, type Actor, Denied } from "./identity.ts";
const path = "/api/v1/products/catalog";
const edit = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("balance"),
    service: z.enum(services),
    algorithm: config.shape.algorithm,
    weights: config.shape.weights,
  }),
  z.object({
    type: z.literal("rate"),
    scope: z.enum([
      "global",
      "service",
      "organization",
      "ip",
      "user",
      "key",
      "endpoint",
    ]),
    ...policy.shape,
  }),
  z.object({
    type: z.literal("cache"),
    seconds: z.number().int().min(0).max(86400),
  }),
  z.object({ type: z.literal("invalidate") }),
  z.object({
    type: z.literal("drain"),
    service: z.enum(services),
    index: z.number().int().min(-1).max(1),
  }),
]);
export function monitor(db: Pool, shared: ReturnType<typeof distributed>) {
  const events: object[] = [];
  let groups: Record<Service, ReturnType<typeof pool>>;
  let store: ReturnType<typeof cache>;
  const base = shared.policies();
  type Changes = Record<string, z.infer<typeof edit>>;
  function policies(changes: Changes) {
    const rules = base.map((r) => {
      const update = changes["rate" + r.scope];
      if (update?.type !== "rate") return r;
      const { type, ...fields } = update;
      void type;
      return { ...r, ...fields };
    });
    if (
      rules.filter((r) => r.algorithm === "leaky").length > 1 ||
      rules.some((r) => r.override && ["token", "leaky"].includes(r.algorithm))
    )
      throw new Denied(400);
    return rules;
  }
  function apply(changes: Changes) {
    shared.update(policies(changes));
    for (const change of Object.values(changes)) {
      if (change.type === "cache") store.paths[path] = change.seconds;
      if (change.type === "drain") {
        const nodes = groups[change.service].nodes;
        nodes.forEach(
          (n, i) => (n.drained = nodes.length > 1 && change.index === i),
        );
      }
      if (change.type === "balance") {
        const group = groups[change.service];
        if (
          group.cfg.algorithm !== change.algorithm ||
          String(group.cfg.weights) !== String(change.weights)
        ) {
          group.cfg.algorithm = change.algorithm;
          group.cfg.weights = change.weights;
          group.nodes.forEach((n, i) => {
            n.weight = change.weights[i]!;
            n.score = 0;
          });
        }
      }
    }
  }
  let version = 0;
  async function sync() {
    const row = (
      await db.query(
        "select version,dashboard from configuration_versions join organizations on organizations.id=organization_id where slug='local-demo'",
      )
    ).rows[0];
    if (row && Number(row.version) > version) {
      apply(row.dashboard);
      version = Number(row.version);
    }
  }
  async function save(a: Actor, input: unknown) {
    const change = edit.parse(input);
    if (change.type === "rate" && !base.some((r) => r.scope === change.scope))
      throw new Denied(400);
    if (
      change.type === "drain" &&
      change.index >= 0 &&
      !groups[change.service].nodes.some(
        (n, i) => i !== change.index && n.state === "CLOSED",
      )
    )
      throw new Denied(400);
    await transaction(db, async (tx) => {
      if (change.type === "invalidate") await store.invalidate();
      else {
        const current = (
          await tx.query(
            "select dashboard from configuration_versions where organization_id=$1 for update",
            [a.org],
          )
        ).rows[0].dashboard;
        const name =
          change.type +
          (change.type === "balance" || change.type === "drain"
            ? change.service
            : change.type === "rate"
              ? change.scope
              : "");
        current[name] = change;
        policies(current);
        await tx.query(
          "update configuration_versions set dashboard=$1,version=version+1,updated_at=now() where organization_id=$2",
          [current, a.org],
        );
      }
      await audit(tx, a, "console." + change.type);
    });
    await sync();
  }
  return {
    save,
    sync,
    attach(p: typeof groups, c: typeof store) {
      groups = p;
      store = c;
      const timer = setInterval(
        () =>
          void sync().catch(() => console.error("Settings sync unavailable")),
        2000,
      );
      return timer;
    },
    record(e: object) {
      events.unshift({ ...e, time: Date.now() });
      if (events.length > 500) events.pop();
    },
    snapshot(admin: boolean) {
      return {
        time: Date.now(),
        uptime: process.uptime(),
        redis: shared.client.isReady,
        version,
        events: admin
          ? events
          : events.map((e) => ({ ...e, id: undefined, route: undefined })),
        rules: shared.policies(),
        ttl: store.paths[path] ?? 0,
        stats: store.stats,
        services: services.map((name) => ({
          name,
          algorithm: groups[name].cfg.algorithm,
          weights: groups[name].cfg.weights,
          nodes: groups[name].nodes.map((n) => ({
            name: n.target.hostname,
            state: n.state,
            active: n.active,
            drained: n.drained,
            failures: n.failures,
            weight: n.weight,
          })),
        })),
      };
    },
  };
}
