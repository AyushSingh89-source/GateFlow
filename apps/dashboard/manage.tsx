import { useState, type ReactNode } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  call,
  client,
  type Route,
  type Key,
  type Snapshot,
  type Me,
  type Entry,
} from "./api.ts";
import { Button } from "./button.tsx";
import { Copy, Check } from "lucide-react";
type Fields = Record<string, string>;
function Form({
  children,
  save,
  label = "Save changes",
}: {
  children: ReactNode;
  save: (data: Fields) => void;
  label?: string;
}) {
  return (
    <form
      className="fields"
      onSubmit={(e) => {
        e.preventDefault();
        save(Object.fromEntries(new FormData(e.currentTarget)) as Fields);
      }}
    >
      {children}
      <Button>{label}</Button>
    </form>
  );
}
function number(
  name: string,
  label: string,
  value: number,
  max = 100000,
  min = 1,
) {
  return (
    <label key={name}>
      {label}
      <input
        name={name}
        type="number"
        min={min}
        max={max}
        required
        defaultValue={value}
      />
    </label>
  );
}
function select(
  name: string,
  label: string,
  options: string[],
  value?: string,
) {
  return (
    <label>
      {label}
      <select name={name} defaultValue={value}>
        {options.map((o) => (
          <option key={o} value={o}>
            {o.replaceAll("_", " ")}
          </option>
        ))}
      </select>
    </label>
  );
}
export function Manage({ page, s, me }: { page: string; s: Snapshot; me: Me }) {
  const admin = me.role === "admin";
  const [secret, show] = useState(""),
    [copied, copy] = useState(false);
  const routes = useQuery({
    queryKey: ["routes"],
    queryFn: () => call<Route[]>("routes"),
    enabled: page === "API routes" || page === "API keys",
  });
  const keys = useQuery({
    queryKey: ["keys"],
    queryFn: () => call<Key[]>("keys"),
    enabled: page === "API keys",
  });
  const mutation = useMutation({
    mutationFn: ({
      path,
      body,
      method,
    }: {
      path: string;
      body: unknown;
      method: string;
    }) => call<{ key?: string } | undefined>(path, body, method),
    onSuccess: (data) => {
      if (data?.key) {
        show(data.key);
        copy(false);
      }
      void client.invalidateQueries();
    },
  });
  function save(body: unknown, path = "settings", method = "PATCH") {
    mutation.mutate({ body, path, method });
  }
  const eligible =
    routes.data?.filter((r) => r.enabled && r.auth !== "jwt") ?? [];
  const events: Entry[] = s.events;
  return (
    <>
      {mutation.isError ? (
        <p role="alert">{mutation.error.message}</p>
      ) : mutation.isSuccess ? (
        <p className="good">Changes saved</p>
      ) : null}
      {(keys.isError || routes.isError) && (
        <p role="alert">Unable to retrieve records.</p>
      )}
      {!admin && !["API keys", "System health", "Settings"].includes(page) && (
        <p>
          Developer access · Configuration changes require an administrator.
        </p>
      )}
      <fieldset disabled={mutation.isPending}>
        {page === "API routes" && (
          <>
            {admin && (
              <section>
                <h2>Register a protected route</h2>
                <Form
                  label="Create route"
                  save={(v) =>
                    save({ ...v, timeout: Number(v.timeout) }, "routes", "POST")
                  }
                >
                  <label>
                    Prefix
                    <input
                      required
                      name="prefix"
                      pattern="/api/v1/[a-z0-9\-]+"
                      placeholder="/api/v1/team-orders"
                    />
                  </label>
                  {select("method", "Method", [
                    "GET",
                    "POST",
                    "HEAD",
                    "PATCH",
                    "PUT",
                    "DELETE",
                  ])}
                  {select(
                    "service",
                    "Destination",
                    s.services.map((g) => g.name),
                  )}
                  {select("auth", "Authentication", ["either", "jwt", "key"])}
                  {number("timeout", "Timeout (ms)", 5000, 60000, 10)}
                </Form>
              </section>
            )}
            <section>
              <h2>Managed routes</h2>
              <p>Public demo prefixes remain reserved.</p>
              {!routes.data?.length && <p>No managed routes yet.</p>}
              {routes.data?.map((r) => (
                <div key={r.id} className="row">
                  <b>
                    {r.method} {r.prefix}
                  </b>
                  <small>
                    {r.service} · {r.auth} · {r.timeout} ms
                  </small>
                  <span>{r.enabled ? "Enabled" : "Disabled"}</span>
                  {admin && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        save({ enabled: !r.enabled }, "routes/" + r.id)
                      }
                    >
                      {r.enabled ? "Disable" : "Enable"}
                    </Button>
                  )}
                </div>
              ))}
            </section>
          </>
        )}
        {page === "API keys" && (
          <>
            {secret && (
              <section>
                <h2>Save your new key now</h2>
                <p>This is the only time you can see the full value.</p>
                <code>{secret}</code>
                <div className="flex gap-2 mt-3">
                  <Button
                    onClick={async () => {
                      await navigator.clipboard.writeText(secret);
                      copy(true);
                    }}
                  >
                    {copied ? <Check /> : <Copy />}Copy
                  </Button>
                  <Button variant="outline" onClick={() => show("")}>
                    Dismiss
                  </Button>
                </div>
              </section>
            )}
            <section>
              <h2>Issue an API key</h2>
              {eligible.length ? (
                <Form
                  label="Create key"
                  save={(v) =>
                    save(
                      { routes: [v.route], days: Number(v.days) },
                      "keys",
                      "POST",
                    )
                  }
                >
                  <label>
                    Route
                    <select name="route">
                      {eligible.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.method} {r.prefix}
                        </option>
                      ))}
                    </select>
                  </label>
                  {number("days", "Lifetime (days)", 30, 365)}
                </Form>
              ) : (
                <p>
                  An administrator must enable a key-compatible route first.
                </p>
              )}
            </section>
            <section>
              <h2>Issued keys</h2>
              {!keys.data?.length && <p>No keys issued.</p>}
              {keys.data?.map((k) => (
                <div className="row" key={k.id}>
                  <b>{k.prefix}…</b>
                  <small>
                    {k.usage_count} uses · expires{" "}
                    {new Date(k.expires_at).toLocaleDateString()}
                  </small>
                  {k.revoked_at
                    ? "Revoked"
                    : Date.parse(k.expires_at) < Date.now()
                      ? "Expired"
                      : ["Rotate", "Revoke"].map((action) => (
                          <Button
                            key={action}
                            variant="outline"
                            onClick={() => {
                              if (
                                confirm(
                                  action +
                                    " this key? Existing callers will lose access.",
                                )
                              ) {
                                show("");
                                save(
                                  {},
                                  "keys/" +
                                    k.id +
                                    (action === "Rotate" ? "/rotate" : ""),
                                  action === "Rotate" ? "POST" : "DELETE",
                                );
                              }
                            }}
                          >
                            {action}
                          </Button>
                        ))}
                </div>
              ))}
            </section>
          </>
        )}
        {page === "Rate limits" &&
          s.rules.map((r) => (
            <section key={JSON.stringify(r)}>
              <h2 className="capitalize">{r.scope} quota</h2>
              <fieldset disabled={!admin}>
                <Form
                  save={(v) => save({ type: "rate", scope: r.scope, ...v })}
                >
                  {select(
                    "algorithm",
                    "Algorithm",
                    ["fixed", "sliding", "token", "leaky"],
                    r.algorithm,
                  )}
                  {number("quota", "Limit", r.quota)}
                  {number("windowMs", "Window (ms)", r.windowMs, 86400000)}
                  {number("capacity", "Bucket capacity", r.capacity)}
                  {number("maxWaitMs", "Queue wait (ms)", r.maxWaitMs, 60000)}
                </Form>
              </fieldset>
            </section>
          ))}
        {["Services", "Load balancing", "Circuit breakers"].includes(page) &&
          s.services.map((g) => (
            <section key={g.name}>
              <h2 className="capitalize">{g.name} service</h2>
              {page === "Load balancing" ? (
                <fieldset
                  disabled={!admin}
                  key={g.algorithm + g.weights.join()}
                >
                  <Form
                    save={(v) =>
                      save({
                        type: "balance",
                        service: g.name,
                        algorithm: v.algorithm,
                        weights: [Number(v.a), Number(v.b)],
                      })
                    }
                  >
                    {select(
                      "algorithm",
                      "Strategy",
                      [
                        "round_robin",
                        "weighted",
                        "least_connections",
                        "consistent_hash",
                      ],
                      g.algorithm,
                    )}
                    {number("a", "Primary weight", g.weights[0])}
                    {number("b", "Secondary weight", g.weights[1])}
                  </Form>
                </fieldset>
              ) : (
                g.nodes.map((n) => (
                  <div key={n.name} className="row">
                    <b>{n.name}</b>
                    <small>
                      {n.active} active · {n.failures} failures · weight{" "}
                      {n.weight}
                    </small>
                    <span className={n.state === "CLOSED" ? "good" : "bad"}>
                      {n.state}
                    </span>
                    {admin && page === "Services" && g.nodes.length > 1 && (
                      <Button
                        variant="outline"
                        onClick={() =>
                          save({
                            type: "drain",
                            service: g.name,
                            index: n.drained ? -1 : g.nodes.indexOf(n),
                          })
                        }
                      >
                        {n.drained ? "Resume" : "Drain"}
                      </Button>
                    )}
                  </div>
                ))
              )}
            </section>
          ))}
        {page === "Circuit breakers" && (
          <section>
            <h2>Recent failures and transitions</h2>
            {!events.some((e) => !e.status) && <p>None recorded.</p>}
            {events
              .filter((e) => !e.status)
              .map((e, i) => (
                <div className="row" key={i}>
                  {new Date(e.time).toLocaleTimeString()} · {e.instance} ·{" "}
                  {e.from ? e.from + " → " + e.to : e.failures + " failures"}
                </div>
              ))}
          </section>
        )}
        {page === "Cache" && (
          <section>
            <h2>Public product catalog</h2>
            <p>
              /api/v1/products/catalog · {s.stats.hits} hits · {s.stats.misses}{" "}
              misses
            </p>
            <fieldset disabled={!admin}>
              <Form
                key={s.ttl}
                save={(v) => save({ type: "cache", seconds: Number(v.ttl) })}
              >
                {number(
                  "ttl",
                  "TTL in seconds · 0 disables caching",
                  s.ttl,
                  86400,
                  0,
                )}
              </Form>
              <Button
                variant="outline"
                onClick={() =>
                  confirm("Invalidate all public cache entries?") &&
                  save({ type: "invalidate" })
                }
              >
                Invalidate public cache
              </Button>
            </fieldset>
          </section>
        )}
        {page === "System health" && (
          <section>
            <h2>Gateway 01</h2>
            {[
              "Uptime · " + Math.floor(s.uptime) + " s",
              "Redis · " + (s.redis ? "Connected" : "Disconnected"),
              "PostgreSQL · Connected",
              "Configuration version · " + s.version,
              ...s.services.flatMap((g) =>
                g.nodes.map((n) => n.name + " · " + n.state),
              ),
            ].map((x) => (
              <div className="row" key={x}>
                {x}
              </div>
            ))}
          </section>
        )}
        {page === "Settings" && (
          <section>
            <h2>Account</h2>
            <p>Role · {me.role}</p>
            <p>User · {me.user}</p>
            <p>Organization · {me.org}</p>
            <p>
              Use the theme switch in the header to change this device’s
              appearance.
            </p>
          </section>
        )}
      </fieldset>
    </>
  );
}
