import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createClient } from "redis";
import { z } from "zod";
import { policy } from "./index.ts";
const script = readFileSync(new URL("./admit.lua", import.meta.url), "utf8");
// Redis identifies a cached Lua script by its SHA-1 digest.
const scriptId = createHash("sha1").update(script).digest("hex");
const rule = policy
  .extend({
    scope: z.enum([
      "service",
      "global",
      "ip",
      "endpoint",
      "organization",
      "user",
      "key",
    ]),
    override: z
      .object({
        start: z.number().int().nonnegative(),
        endMs: z.number().int(),
        quota: z.number().int().min(1).max(100000),
      })
      .strict()
      .refine((x) => x.start < x.endMs)
      .optional(),
  })
  .strict()
  .refine((r) => !r.override || ["fixed", "sliding"].includes(r.algorithm));
const schema = z
  .array(rule)
  .min(1)
  .max(7)
  .refine(
    (rs) =>
      new Set(rs.map((r) => r.scope)).size === rs.length &&
      rs.filter((r) => r.algorithm === "leaky").length <= 1,
  );
type Subject = Partial<Record<z.infer<typeof rule>["scope"], string>>;
export function distributed(
  url: string,
  input: unknown,
  namespace = "gateway",
  failure: "open" | "closed" = "closed",
  authenticatedScopes = false,
) {
  let configured = schema.parse(input);
  if (
    authenticatedScopes &&
    !configured.some((r) => !["key", "organization", "user"].includes(r.scope))
  )
    throw Error("Missing public policy");
  const client = createClient({
    url,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 1024,
    socket: { connectTimeout: 1000 },
  });
  client.on("error", () => {});
  let observer: ((ms: number) => void) | undefined;
  async function admit(subject: Subject, signal: AbortSignal, budget: number) {
    const rules = authenticatedScopes
      ? configured.filter(
          (r) =>
            !["key", "organization", "user"].includes(r.scope) ||
            subject[r.scope],
        )
      : configured;
    const json = JSON.stringify(rules);
    const leaky = rules.find((r) => r.algorithm === "leaky");
    const start = performance.now();
    const keys = rules.flatMap((r) => {
      const id = r.scope === "global" ? "all" : subject[r.scope];
      if (!id) throw Error("Missing trusted subject");
      const key =
        "gf:" +
        namespace +
        ":" +
        createHash("sha256")
          .update(
            JSON.stringify([r.scope, id, r.algorithm, r.windowMs, r.capacity]),
          )
          .digest("hex");
      return [key, key + ":events"];
    });
    const timeout = AbortSignal.timeout(
      Math.max(1, Math.min(500, Math.floor(budget))),
    );
    const stop = AbortSignal.any([signal, timeout]);
    let reply;
    let rejectWait: () => void = () => undefined;
    try {
      if (!client.isReady) throw Error("offline");
      stop.throwIfAborted();
      const interrupted = new Promise<never>((_, reject) => {
        rejectWait = () => reject(stop.reason);
        stop.addEventListener("abort", rejectWait, { once: true });
      });
      const evalStart = performance.now();
      const connection = client.withCommandOptions({ abortSignal: stop });
      const args = {
        keys,
        arguments: [json, String(Math.max(1, budget)), randomUUID()],
      };
      const operation = connection
        .evalSha(scriptId, args)
        .catch((error: unknown) => {
          // Only a missing script guarantees no quota was charged.
          if (!(
            error instanceof Error && error.message.startsWith("NOSCRIPT ")
          ))
            throw error;
          stop.throwIfAborted();
          return connection.eval(script, args);
        });
      reply = (await Promise.race([interrupted, operation])) as number[];
      observer?.(performance.now() - evalStart);
    } catch (error) {
      if (failure === "open" && !signal.aborted) return null;
      throw error;
    } finally {
      stop.removeEventListener("abort", rejectWait);
    }
    const [ok, limit, remaining, resetMs, delay] = reply as [
      number,
      number,
      number,
      number,
      number,
    ];
    if (delay > 0) await sleep(delay, undefined, { signal });
    if (
      delay > 0 &&
      performance.now() - start >= Math.min(budget, leaky!.maxWaitMs)
    )
      throw Error("Reservation expired");
    return { allowed: ok === 1, limit, remaining, resetMs };
  }
  return {
    client,
    observeRedis(fn: (ms: number) => void) {
      observer = fn;
    },
    admit,
    policies: () => configured,
    update: (input: unknown) => {
      configured = schema.parse(input);
    },
  };
}
export type Admission = ReturnType<typeof distributed>["admit"];
