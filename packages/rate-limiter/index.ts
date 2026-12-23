import { z } from "zod";
const count = z.coerce.number().int().positive().max(100000);
export const policy = z.object({
  algorithm: z.enum(["fixed", "sliding", "token", "leaky"]).default("token"),
  quota: count.default(60),
  capacity: count.default(60),
  windowMs: z.coerce.number().int().positive().max(86400000).default(60000),
  maxWaitMs: z.coerce.number().int().positive().max(60000).default(2000),
});
type Result = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetMs: number;
};
type Ticket = { finish: (result: Result) => void; expires: number };
export function createLimiter(
  input: z.input<typeof policy>,
  clock = () => Math.floor(performance.timeOrigin + performance.now()),
) {
  const { algorithm, quota, windowMs, capacity, maxWaitMs } =
    policy.parse(input);
  let last = 0;
  function now() {
    return (last = Math.max(last, clock()));
  }
  function decision(
    limit: number,
    remaining: number,
    resetMs: number,
    allowed = true,
  ): Result {
    return {
      limit,
      remaining,
      resetMs: Math.max(0, Math.ceil(resetMs)),
      allowed,
    };
  }
  let end = 0,
    used = 0;
  function fixed(t: number) {
    if (t >= end) {
      end = t - (t % windowMs) + windowMs;
      used = 0;
    }
    const ok = used < quota;
    if (ok) used++;
    return decision(quota, quota - used, end - t, ok);
  }
  const times: number[] = [];
  let head = 0,
    size = 0;
  function sliding(t: number) {
    while (size && times[head]! <= t - windowMs) {
      head = (head + 1) % quota;
      size--;
    }
    const ok = size < quota;
    if (ok) {
      times[(head + size) % quota] = t;
      size++;
    }
    return decision(quota, quota - size, times[head]! + windowMs - t, ok);
  }
  // One token costs windowMs units. Each elapsed millisecond earns quota units.
  const ceiling = capacity * windowMs;
  let credits = ceiling,
    updated = 0;
  function token(t: number) {
    credits = Math.min(ceiling, credits + (t - updated) * quota);
    updated = t;
    const ok = credits >= windowMs;
    if (ok) credits -= windowMs;
    return decision(
      capacity,
      Math.floor(credits / windowMs),
      (Math.min(ceiling, (Math.floor(credits / windowMs) + 1) * windowMs) -
        credits) /
        quota,
      ok,
    );
  }
  const interval = Math.ceil(windowMs / quota);
  const queue = new Set<Ticket>();
  let next = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  function pump() {
    clearTimeout(timer);
    const t = now();
    let first = queue.values().next().value;
    while (first && first.expires <= t) {
      queue.delete(first);
      first.finish(decision(capacity, 0, Math.max(1, next - t), false));
      first = queue.values().next().value;
    }
    if (first && t >= next) {
      queue.delete(first);
      next = t + interval;
      first.finish(decision(capacity, capacity - queue.size, interval));
    }
    if (queue.size) timer = setTimeout(pump, next - t);
  }
  function leaky(t: number, signal: AbortSignal | undefined, budget: number) {
    const wait = Math.min(maxWaitMs, budget);
    const delay = Math.max(0, next - t) + queue.size * interval;
    if (signal?.aborted || queue.size >= capacity || delay >= wait)
      return Promise.resolve(
        decision(capacity, 0, Math.max(1, next - t, delay - wait + 1), false),
      );
    return new Promise<Result>((resolve) => {
      const expiry = setTimeout(() => {
        if (queue.delete(ticket)) {
          ticket.finish(
            decision(capacity, 0, Math.max(1, next - now()), false),
          );
          if (!queue.size) clearTimeout(timer);
        }
      }, Math.ceil(wait));
      const ticket: Ticket = {
        expires: t + wait,
        finish(result) {
          clearTimeout(expiry);
          signal?.removeEventListener("abort", abort);
          resolve(result);
        },
      };
      function abort() {
        queue.delete(ticket);
        ticket.finish(decision(capacity, 0, 1, false));
        pump();
      }
      queue.add(ticket);
      signal?.addEventListener("abort", abort, { once: true });
      if (queue.size === 1) pump();
    });
  }
  return async (signal?: AbortSignal, budget = Infinity) => {
    const t = now();
    switch (algorithm) {
      case "fixed":
        return fixed(t);
      case "sliding":
        return sliding(t);
      case "token":
        return token(t);
      case "leaky":
        return leaky(t, signal, budget);
    }
  };
}
