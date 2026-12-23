import { test, expect, vi, afterEach } from "vitest";
import { createLimiter } from "../packages/rate-limiter/index.ts";
const settings = { quota: 3, windowMs: 1000, capacity: 3 };
afterEach(() => {
  vi.useRealTimers();
});
test.each(["fixed", "sliding", "token"] as const)(
  "%s concurrent admission",
  async (algorithm) => {
    const take = createLimiter({ ...settings, algorithm }, () => 10);
    const results = await Promise.all(
      Array.from({ length: 100 }, () => take()),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    expect(results.at(-1)).toMatchObject({ allowed: false, remaining: 0 });
  },
);
test("boundary burst vs rolling expiration and ring wrap", async () => {
  let t = 999;
  const fixed = createLimiter({ ...settings, algorithm: "fixed" }, () => t);
  const sliding = createLimiter({ ...settings, algorithm: "sliding" }, () => t);
  for (let i = 0; i < 3; i++) {
    expect((await fixed()).allowed).toBe(true);
    expect((await sliding()).allowed).toBe(true);
  }
  t = 1000;
  for (let i = 0; i < 3; i++) {
    expect((await fixed()).allowed).toBe(true);
    expect(await sliding()).toMatchObject({ allowed: false, resetMs: 999 });
  }
  t = 1999;
  expect((await sliding()).remaining).toBe(2);
  t = 2000;
  await sliding();
  await sliding();
  t = 2999;
  expect((await sliding()).remaining).toBe(0);
  expect((await sliding()).allowed).toBe(false);
});
test("fractional refill, backward clock and idle cap", async () => {
  let time = 0;
  const take = createLimiter(
    { ...settings, algorithm: "token", capacity: 1 },
    () => time,
  );
  expect((await take()).allowed).toBe(true);
  time = 333;
  expect((await take()).resetMs).toBe(1);
  time = 334;
  expect((await take()).allowed).toBe(true);
  time = 1;
  expect((await take()).allowed).toBe(false);
  time = 100000;
  expect((await take()).remaining).toBe(0);
  expect((await take()).allowed).toBe(false);
});
test("concurrent FIFO, overflow and paced release", async () => {
  vi.useFakeTimers({ now: 0 });
  const take = createLimiter(
    { algorithm: "leaky", quota: 10, windowMs: 1000, capacity: 2 },
    Date.now,
  );
  const releases: number[][] = [];
  const all = Promise.all(
    Array.from({ length: 100 }, async (_, i) => {
      if ((await take()).allowed) releases.push([i, Date.now()]);
    }),
  );
  await vi.advanceTimersByTimeAsync(200);
  await all;
  expect(releases).toEqual([
    [0, 0],
    [1, 100],
    [2, 200],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});
test("queue cancellation, deadline and late timer", async () => {
  vi.useFakeTimers({ now: 0 });
  let t = 0;
  const take = createLimiter(
    {
      algorithm: "leaky",
      quota: 10,
      windowMs: 1000,
      capacity: 1,
      maxWaitMs: 150,
    },
    () => t,
  );
  await take();
  expect((await take(undefined, 100)).allowed).toBe(false);
  const ctrl = new AbortController();
  const pending = take(ctrl.signal);
  ctrl.abort();
  expect((await pending).allowed).toBe(false);
  const delayed = take();
  t = 151;
  await vi.advanceTimersByTimeAsync(100);
  expect((await delayed).allowed).toBe(false);
  expect((await take()).allowed).toBe(true);
});
test("invalid parameters fail fast", () => {
  for (const quota of [0, -1, 0.5, Infinity])
    expect(() => createLimiter({ quota })).toThrow();
});
