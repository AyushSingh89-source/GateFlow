import { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowRight,
  Boxes,
  Cable,
  ChartNoAxesCombined,
  ChevronRight,
  CircuitBoard,
  Database,
  Eye,
  EyeOff,
  Gauge,
  KeyRound,
  Layers,
  LogOut,
  Menu,
  Moon,
  Network,
  Route,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Sun,
  Workflow,
  X,
} from "lucide-react";
import {
  client,
  authenticate,
  call,
  refresh,
  watch,
  type Me,
  type Snapshot,
} from "./api.ts";
import { Button } from "./button.tsx";
import { Traffic, Logs } from "./traffic.tsx";
import { ClusterHistory } from "./history.tsx";
import { Manage } from "./manage.tsx";
import { Playground } from "./play.tsx";
import "./theme.css";
const pages = [
  "Overview",
  "Live traffic",
  "Request logs",
  "API routes",
  "Services",
  "Rate limits",
  "Load balancing",
  "API keys",
  "Circuit breakers",
  "Cache",
  "System health",
  "Playground",
  "Settings",
];
const icons = [
  ChartNoAxesCombined,
  Activity,
  ScrollText,
  Route,
  Boxes,
  SlidersHorizontal,
  Network,
  KeyRound,
  CircuitBoard,
  Database,
  Gauge,
  Workflow,
  Settings,
];
function Brand() {
  return (
    <div className="brand">
      <span>
        <Layers size={23} />
      </span>
      GateFlow
    </div>
  );
}
function Login({ enter }: { enter: () => void }) {
  const [register, set] = useState(false),
    [error, show] = useState(""),
    [busy, wait] = useState(false),
    [visible, toggle] = useState(false);
  return (
    <main className="login">
      <div className="poster">
        <Brand />
        <div>
          <small>GATEWAY OPERATIONS</small>
          <h1>
            One view of
            <br />
            every request.
          </h1>
          <p>Manage API access, shape traffic and monitor service health.</p>
        </div>
        <svg viewBox="0 0 600 310" aria-hidden="true">
          <defs>
            <linearGradient id="edge" x2="1" y2="1">
              <stop stopColor="#85ffe3" />
              <stop offset="1" stopColor="#146354" />
            </linearGradient>
            <pattern
              id="mesh"
              width="28"
              height="28"
              patternUnits="userSpaceOnUse"
            >
              <circle cx="2" cy="2" r="1" fill="#83d8c3" opacity=".32" />
            </pattern>
          </defs>
          <rect width="600" height="310" fill="url(#mesh)" />
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i} fill="none" stroke="url(#edge)">
              <path
                d={
                  "M0 " +
                  (60 + i * 45) +
                  " h100 l100 " +
                  (90 - i * 45) +
                  " h200 l100 " +
                  (i * 45 - 90) +
                  " h100"
                }
              />
              <circle cx="100" cy={60 + i * 45} r="4" fill="#53ecc9" />
              <circle cx="500" cy={60 + i * 45} r="4" fill="#53ecc9" />
            </g>
          ))}
          {[200, 163, 126].map((y, i) => (
            <g
              transform={"translate(300 " + y + ")"}
              key={y}
              stroke="url(#edge)"
              strokeWidth="2"
            >
              <path d="M-122 0v16L0 78l122-62V0" fill="#084b49" />
              <path
                d="M-122 0L0-62 122 0 0 62Z"
                fill={["#0b3437", "#10514c", "#108374"][i]}
              />
              <path d="M-98 0L0-50 98 0 0 50Z" fill="none" opacity=".5" />
              <circle cx="81" cy="30" r="3" fill="#b2ffe4" />
            </g>
          ))}
          <path d="M265 125l35-18 35 18-35 18z" fill="#abffdf" />
        </svg>
        <footer>GateFlow / Local workspace</footer>
      </div>
      <div className="signin">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            wait(true);
            show("");
            const data = Object.fromEntries(new FormData(e.currentTarget));
            try {
              if (register) await call("auth/register", data);
              const auth = await call<{ accessToken: string }>(
                "auth/login",
                data,
              );
              authenticate(auth.accessToken);
              enter();
            } catch (err) {
              show((err as Error).message);
            } finally {
              wait(false);
            }
          }}
        >
          <div className="mobileBrand">
            <Brand />
          </div>
          <h1>{register ? "Create account" : "Welcome back"}</h1>
          <p>
            {register
              ? "Join the local workspace as a developer."
              : "Sign in to your gateway console."}
          </p>
          <label>
            Email address
            <input
              type="email"
              name="email"
              autoComplete="email"
              placeholder="you@example.com"
              required
            />
          </label>
          <label>
            Password
            <div className="relative">
              <input
                name="password"
                type={visible ? "text" : "password"}
                minLength={12}
                maxLength={128}
                required
                placeholder="At least 12 characters"
                autoComplete={register ? "new-password" : "current-password"}
              />
              <button
                aria-label="Show or hide password"
                type="button"
                className="eye"
                onClick={() => toggle(!visible)}
              >
                {visible ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </label>
          {error && <p role="alert">{error}</p>}
          <Button disabled={busy} className="w-full">
            {busy ? "Please wait…" : register ? "Create account" : "Sign in"}
            <ArrowRight size={17} />
          </Button>
          <p className="text-center">
            {register ? "Already registered?" : "New to GateFlow?"}{" "}
            <button
              type="button"
              className="link"
              onClick={() => {
                set(!register);
                show("");
              }}
            >
              {register ? "Sign in" : "Create account"}
            </button>
          </p>
        </form>
      </div>
    </main>
  );
}
function Console({ exit }: { exit: () => void }) {
  const [page, setPage] = useState(
      () =>
        pages.find((p) => encodeURIComponent(p) === location.hash.slice(1)) ||
        "Overview",
    ),
    [open, setOpen] = useState(false),
    [live, setLive] = useState(false),
    [light, theme] = useState(localStorage.getItem("theme") === "light");
  useEffect(() => {
    const c = new AbortController();
    void watch(c.signal, setLive);
    const navigate = () => {
      setPage(
        pages.find((p) => encodeURIComponent(p) === location.hash.slice(1)) ||
          "Overview",
      );
      setOpen(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", navigate);
    return () => {
      c.abort();
      window.removeEventListener("hashchange", navigate);
    };
  }, []);
  const me = useQuery({ queryKey: ["me"], queryFn: () => call<Me>("me") });
  const data = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => call<Snapshot>("snapshot"),
    refetchInterval: live ? 15000 : 4000,
  });
  const s = data.data;
  return (
    <div className={light ? "console light" : "console"}>
      <aside className={open ? "show" : ""}>
        <div className="between">
          <Brand />
          <button className="mobile" onClick={() => setOpen(false)}>
            <X />
          </button>
        </div>
        <div className="workspace">
          <Cable size={18} />
          Local workspace
        </div>
        <nav>
          {pages.map((p, i) => {
            const Icon = icons[i]!;
            return (
              <div key={p}>
                {[0, 3, 8, 11].includes(i) && (
                  <small>
                    {
                      {
                        0: "Monitor",
                        3: "Configure",
                        8: "Reliability",
                        11: "Tools",
                      }[i]
                    }
                  </small>
                )}
                <a className={page === p ? "selected" : ""} href={"#" + p}>
                  <Icon size={17} />
                  {p}
                </a>
              </div>
            );
          })}
        </nav>
        <div className="account">
          <span>{me.data?.role.slice(0, 1).toUpperCase()}</span>
          <div>
            {me.data?.role}
            <small>Local demo</small>
          </div>
          <button
            aria-label="Sign out"
            onClick={async () => {
              try {
                await call("auth/logout", {});
              } catch {
                alert("Logout failed. Please retry.");
                return;
              }
              exit();
            }}
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>
      <main className="content">
        <header>
          <button
            className="mobile"
            aria-label="Menu"
            onClick={() => setOpen(true)}
          >
            <Menu />
          </button>
          <span>Workspace</span>
          <ChevronRight size={14} />
          {page}
          <small className="ml-auto">
            <i className={live && !data.isError ? "" : "red"} />
            {data.isError ? "Offline" : live ? "Live" : "Connecting"}
          </small>
          <button
            aria-label="Change theme"
            onClick={() => {
              theme(!light);
              localStorage.setItem("theme", light ? "dark" : "light");
            }}
          >
            {light ? <Moon size={18} /> : <Sun size={18} />}
          </button>
        </header>
        <article>
          <h1>{page}</h1>
          {(data.isError || me.isError) && (
            <p role="alert">
              Could not refresh the console. Data may be stale.
            </p>
          )}
          {!s || !me.data ? (
            <p>Connecting to Gateway 01…</p>
          ) : page === "Overview" || page === "Live traffic" ? (
            <Traffic s={s} live={page === "Live traffic"} />
          ) : page === "Request logs" ? (
            me.data.role === "admin" ? (
              <ClusterHistory />
            ) : (
              <Logs items={s.events.filter((e) => e.status)} />
            )
          ) : page === "Playground" ? (
            <Playground />
          ) : (
            <Manage key={page} me={me.data} s={s} page={page} />
          )}
        </article>
      </main>
    </div>
  );
}
function App() {
  const [active, set] = useState<boolean>();
  function exit() {
    authenticate("");
    client.clear();
    set(false);
  }
  useEffect(() => {
    void refresh().then(set);
    window.addEventListener("expired", exit);
    return () => window.removeEventListener("expired", exit);
  }, []);
  return active === undefined ? (
    <Brand />
  ) : active ? (
    <Console exit={exit} />
  ) : (
    <Login enter={() => set(true)} />
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>,
);
