import { useState, useEffect } from "react";
import { createLimiter } from "../../packages/rate-limiter/index.ts";
import { Button } from "./button.tsx";
import { Play } from "lucide-react";
const algorithms = ["fixed", "sliding", "token", "leaky"] as const;
export function Playground() {
  const [refill, setRefill] = useState<{
    start: number;
    left: number;
    capacity: number;
    rate: number;
  }>();
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (!refill) return;
    const timer = setInterval(() => {
      const value = Math.min(
        refill.capacity,
        refill.left + (performance.now() - refill.start) * refill.rate,
      );
      setLevel(value);
      if (value >= refill.capacity) clearInterval(timer);
    }, 75);
    return () => clearInterval(timer);
  }, [refill]);
  const [busy, setBusy] = useState(false),
    [rows, setRows] = useState<
      { name: string; ok: boolean; ms: number; left: number }[]
    >([]);
  return (
    <>
      <section>
        <h2>Simulate a burst</h2>
        <p>
          Uses isolated in-memory limiters. No gateway traffic or quota is
          consumed.
        </p>
        <form
          className="fields"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setBusy(true);
            setRows([]);
            setRefill(undefined);
            const start = performance.now();
            try {
              await Promise.all(
                algorithms
                  .filter(
                    (a) => f.get("method") === "all" || f.get("method") === a,
                  )
                  .map(async (name) => {
                    const take = createLimiter({
                      algorithm: name,
                      quota: Number(f.get("quota")),
                      capacity: Number(f.get("capacity")),
                      windowMs: Number(f.get("windowMs")),
                      maxWaitMs: 3000,
                    });
                    await Promise.all(
                      Array.from(
                        { length: Number(f.get("burst")) },
                        async () => {
                          const result = await take();
                          if (name === "token") {
                            setLevel(result.remaining);
                            setRefill({
                              start: performance.now(),
                              left: result.remaining,
                              capacity: Number(f.get("capacity")),
                              rate:
                                Number(f.get("quota")) /
                                Number(f.get("windowMs")),
                            });
                          }
                          setRows((prev) => [
                            ...prev,
                            {
                              name,
                              ok: result.allowed,
                              ms: Math.round(performance.now() - start),
                              left: result.remaining,
                            },
                          ]);
                        },
                      ),
                    );
                  }),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Algorithm
            <select name="method">
              <option value="all">Compare all</option>
              {algorithms.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          {["quota", "capacity", "windowMs", "burst"].map((k, i) => (
            <label key={k}>
              {["Limit", "Capacity", "Window (ms)", "Concurrent calls"][i]}
              <input
                type="number"
                required
                name={k}
                min={1}
                max={i === 2 ? 60000 : 100}
                defaultValue={[5, 8, 1000, 16][i]}
              />
            </label>
          ))}
          <Button disabled={busy}>
            <Play size={16} />
            {busy ? "Running…" : "Run simulation"}
          </Button>
        </form>
        {refill && (
          <label>
            Token refill estimate · {level.toFixed(1)} / {refill.capacity}
            <progress
              className="w-full accent-teal-400"
              value={level}
              max={refill.capacity}
            />
          </label>
        )}
      </section>
      {algorithms.map((a) => {
        const hits = rows.filter((r) => r.name === a),
          ok = hits.filter((r) => r.ok).length;
        return hits.length ? (
          <section key={a}>
            <h2>
              {a} · {ok} accepted / {hits.length - ok} rejected
            </h2>
            <div className="flex flex-wrap gap-1 my-4">
              {hits.map((r, i) => (
                <span
                  className={"tile " + (r.ok ? "good" : "bad")}
                  key={i}
                  title={r.ms + "ms · " + r.left + " remaining"}
                >
                  {r.ok ? "✓" : "×"}
                </span>
              ))}
            </div>
            <p>
              Last decision at {hits.at(-1)?.ms} ms · {hits.at(-1)?.left}{" "}
              remaining
            </p>
          </section>
        ) : null;
      })}
    </>
  );
}
