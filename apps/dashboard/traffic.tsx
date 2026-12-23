import { useState } from "react";
import {
  AreaChart,
  Area,
  ResponsiveContainer,
  CartesianGrid,
  Tooltip,
  XAxis,
  YAxis,
  PieChart,
  Pie,
} from "recharts";
import {
  Activity,
  Timer,
  ShieldAlert,
  ArrowUpRight,
  Layers,
} from "lucide-react";
import type { Entry, Snapshot } from "./api.ts";
const time = (t: number) => new Date(t).toLocaleTimeString("en-GB");
export function Logs({ items }: { items: Entry[] }) {
  const [q, search] = useState("");
  const rows = items.filter((r) =>
    JSON.stringify(r).toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <section>
      <div className="between">
        <h2>Recent requests</h2>
        <input
          className="search"
          placeholder="Filter by route, status or ID"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {[
                "Time",
                "Gateway",
                "Method",
                "Route",
                "Status",
                "Duration",
                "Upstream",
                "Instance",
                "Cache",
                "Request ID",
              ].map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>
                  {r.gateway ? new Date(r.time).toLocaleString() : time(r.time)}
                </td>
                <td>{r.gateway ?? "gateway"}</td>
                <td>
                  <b>{r.method}</b>
                </td>
                <td>{r.route ?? "—"}</td>
                <td>
                  <span className={r.status! >= 400 ? "bad" : "good"}>
                    {r.status}
                  </span>
                </td>
                <td>{r.ms} ms</td>
                <td>{r.upstreamMs == null ? "—" : r.upstreamMs + " ms"}</td>
                <td>{r.instance ?? "—"}</td>
                <td>{r.cache ?? "—"}</td>
                <td>{r.id ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p>No matching requests in this gateway's recent history.</p>
      )}
    </section>
  );
}
export function Traffic({ s, live }: { s: Snapshot; live: boolean }) {
  const [range, set] = useState(60);
  const items: Entry[] = s.events;
  const requests = items.filter(
    (e) => e.status && s.time - e.time < range * 1000,
  );
  const n = requests.length;
  const series = Array.from({ length: 30 }, (_, i) => {
    const t = s.time - ((30 - i) * range * 1000) / 30;
    const batch = requests.filter(
      (e) => e.time >= t && e.time < t + (range * 1000) / 30,
    );
    return {
      time: time(t),
      Requests: batch.length,
      Errors: batch.filter((e) => e.status! >= 400).length,
    };
  });
  const colors = ["#32d5ad", "#7d8af8", "#ffb663", "#fc7188"];
  const codes = ["2xx", "3xx", "4xx", "5xx"].map((name, i) => ({
    name,
    fill: colors[i],
    value: requests.filter((e) => Math.floor(e.status! / 100) === i + 2).length,
  }));
  const p95 = requests.map((r) => r.ms!).sort((a, b) => a - b)[
    Math.ceil(n * 0.95) - 1
  ];
  return (
    <>
      <div className="between">
        <p>Gateway 01 · Latest 500 events · {range / 30}s buckets</p>
        <select
          aria-label="Time period"
          value={range}
          onChange={(e) => set(+e.target.value)}
        >
          {[60, 300, 900].map((t) => (
            <option key={t} value={t}>
              Last {t / 60} min
            </option>
          ))}
        </select>
      </div>
      <div className="metrics">
        {[Layers, Activity, ArrowUpRight, Timer, ShieldAlert].map((Icon, i) => (
          <section key={i}>
            <small>
              <Icon size={16} />
              {
                [
                  "Requests",
                  "Requests / sec",
                  "Error rate",
                  "P95 latency",
                  "Rate limited",
                ][i]
              }
            </small>
            <strong>
              {
                [
                  n,
                  (n / range).toFixed(2),
                  n
                    ? (((codes[2]!.value + codes[3]!.value) * 100) / n).toFixed(
                        1,
                      ) + "%"
                    : "—",
                  n ? p95 + " ms" : "—",
                  requests.filter((r) => r.status === 429).length,
                ][i]
              }
            </strong>
          </section>
        ))}
      </div>
      <div className="duo">
        <section>
          <div className="between">
            <h2>Request volume</h2>
            <small>
              <i />
              Requests <i className="red" />
              Errors
            </small>
          </div>
          <div className="chart">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 18, right: 12 }}>
                <defs>
                  <linearGradient id="sea" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#32d5ad" stopOpacity=".45" />
                    <stop offset="100%" stopColor="#32d5ad" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  vertical={false}
                  stroke="var(--line)"
                  strokeDasharray="4 4"
                />
                <XAxis
                  dataKey="time"
                  minTickGap={34}
                  stroke="var(--muted)"
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  width={28}
                  axisLine={false}
                  tickLine={false}
                  stroke="var(--muted)"
                />
                <Tooltip
                  contentStyle={{
                    background: "var(--panel)",
                    borderColor: "var(--line)",
                  }}
                />
                <Area
                  dataKey="Requests"
                  stroke="#32d5ad"
                  strokeWidth={2}
                  fill="url(#sea)"
                  isAnimationActive={false}
                />
                <Area
                  dataKey="Errors"
                  stroke="#fc7188"
                  fill="none"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
            {!n && <span className="empty">Waiting for API traffic</span>}
          </div>
        </section>
        <section>
          <h2>Response status</h2>
          <div className="statusRing">
            <PieChart width={150} height={150}>
              <Pie
                data={n ? codes : [{ value: 1, fill: "var(--line)" }]}
                dataKey="value"
                innerRadius={52}
                outerRadius={66}
                stroke="none"
                isAnimationActive={false}
              />
            </PieChart>
            <strong>{n}</strong>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {codes.map((c) => (
              <small key={c.name}>
                <i style={{ background: c.fill }} />
                {c.name}
                <b>{c.value}</b>
              </small>
            ))}
          </div>
        </section>
      </div>
      {live ? (
        <Logs items={requests} />
      ) : (
        <section>
          <h2>Backend traffic</h2>
          {s.services.map((g) => (
            <div key={g.name} className="row">
              <b>{g.name}</b>
              <div className="flex flex-1 gap-3 flex-wrap">
                {g.nodes.map((node) => (
                  <small key={node.name}>
                    <i
                      className={
                        !node.drained && node.state === "CLOSED" ? "" : "red"
                      }
                    />
                    {node.name} ·{" "}
                    {node.drained
                      ? "Drained"
                      : node.state === "CLOSED"
                        ? "Healthy"
                        : node.state}
                  </small>
                ))}
              </div>
              <b>
                {
                  requests.filter((r) =>
                    g.nodes.some((x) => x.name === r.instance),
                  ).length
                }{" "}
                requests
              </b>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
