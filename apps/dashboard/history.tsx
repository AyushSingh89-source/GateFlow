import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { call, type Entry } from "./api.ts";
import { Logs } from "./traffic.tsx";
import { Button } from "./button.tsx";
type Totals = {
  total: number;
  failed: number;
  successful: number;
  limited: number;
  mean: number | null;
  percentiles: number[] | null;
  hitRatio: number | null;
  breakdown: {
    gateway: string;
    route: string;
    keyId: string | null;
    requests: number;
  }[];
};
export function ClusterHistory() {
  const [mode, setMode] = useState("requests");
  const [pages, setPages] = useState<string[]>([]);
  const [minutes, period] = useState(15);
  const before = pages.at(-1);
  const data = useQuery({
    queryKey: ["history", mode, before],
    queryFn: () =>
      call<{ items: Entry[]; next: string | null }>(
        "history?kind=" + mode + (before ? "&before=" + before : ""),
      ),
    refetchInterval: before ? false : 4000,
  });
  const totals = useQuery({
    queryKey: ["analytics", minutes],
    queryFn: () => call<Totals>("analytics?minutes=" + minutes),
    refetchInterval: 10000,
  });
  const t = totals.data;
  const next = data.data?.next;
  const duration = (n?: number | null) =>
    n == null ? "—" : n.toFixed(1) + " ms";
  return (
    <>
      <div className="between">
        <p>Cluster history · All replicas · PostgreSQL</p>
        <select
          aria-label="Summary period"
          value={minutes}
          onChange={(e) => period(+e.target.value)}
        >
          {[1, 15, 60].map((n) => (
            <option key={n} value={n}>
              Last {n} min
            </option>
          ))}
        </select>
      </div>
      {(data.isError || totals.isError) && (
        <p role="alert">
          History unavailable. Retry after the database reconnects.
        </p>
      )}
      {t && (
        <>
          <div className="metrics">
            {[
              String(t.total),
              duration(t.mean),
              ...[0, 1, 2].map((i) => duration(t.percentiles?.[i])),
            ].map((v, i) => (
              <section key={i}>
                <small>
                  {["Requests", "Mean latency", "P50", "P95", "P99"][i]}
                </small>
                <strong>{v}</strong>
              </section>
            ))}
          </div>
          <section>
            <details>
              <summary className="cursor-pointer">
                Traffic by gateway, route and key ID · Top 100
              </summary>
              <p>
                {t.successful} successful · {t.failed} errors including{" "}
                {t.limited} limited · Cache hit ratio{" "}
                {t.hitRatio == null ? "—" : (t.hitRatio * 100).toFixed(1) + "%"}
              </p>
              {t.breakdown.map((r, i) => (
                <div key={i} className="row break-all">
                  <small>{r.gateway}</small>
                  {r.route ?? "Unmatched"} <code>{r.keyId ?? "No key"}</code>
                  <b>{r.requests}</b>
                </div>
              ))}
            </details>
          </section>
        </>
      )}
      <div className="between">
        <select
          aria-label="History type"
          value={mode}
          onChange={(e) => {
            setMode(e.target.value);
            setPages([]);
          }}
        >
          <option value="requests">API requests</option>
          <option value="circuits">Circuit transitions</option>
        </select>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={!pages.length}
            onClick={() => setPages(pages.slice(0, -1))}
          >
            Newer
          </Button>
          <Button
            variant="outline"
            disabled={!next}
            onClick={() => next && setPages([...pages, next])}
          >
            Older
          </Button>
        </div>
      </div>
      {data.data &&
        (mode === "requests" ? (
          <Logs items={data.data.items} />
        ) : (
          <section>
            {!data.data.items.length && <p>No circuit transitions recorded.</p>}
            {data.data.items.map((r, i) => (
              <div key={i} className="row">
                {new Date(r.time).toLocaleString()} · {r.gateway} · {r.instance}{" "}
                · {r.from} → {r.to} · {r.reason}
              </div>
            ))}
          </section>
        ))}
    </>
  );
}
