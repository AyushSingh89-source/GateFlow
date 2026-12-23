import express from "express";
import { Denied } from "./identity.ts";
import type { control } from "./control.ts";
import { pool } from "./pool.ts";
import { capture, type cache } from "./cache.ts";
import { randomUUID } from "node:crypto";
import {
  Agent,
  createServer,
  request,
  type IncomingHttpHeaders,
} from "node:http";
import { Transform } from "node:stream";
import { routes, type Registry } from "./routes.ts";
import { createLimiter } from "../../packages/rate-limiter/index.ts";
const max = 1024 * 1024;
function clean(input: IncomingHttpHeaders, inbound = false) {
  const out = { ...input };
  if (!inbound)
    for (const key of Object.keys(out))
      if (key.startsWith("ratelimit-")) delete out[key];
  for (const key of [
    "connection",
    "proxy-connection",
    "keep-alive",
    "transfer-encoding",
    "te",
    "trailer",
    "upgrade",
    "proxy-authorization",
    "proxy-authenticate",
    "x-request-id",
    ...(input.connection ?? "").toLowerCase().split(","),
  ])
    delete out[key.trim()];
  if (inbound)
    for (const key of Object.keys(out))
      if (
        [
          "host",
          "authorization",
          "cookie",
          "x-api-key",
          "forwarded",
          "x-real-ip",
          "expect",
        ].includes(key) ||
        key.startsWith("x-forwarded-")
      )
        delete out[key];
  return out;
}
export function gateway(
  registry: Registry,
  table = routes(),
  log = (entry: object) => console.log(JSON.stringify(entry)),
  settings: Parameters<typeof createLimiter>[0] = {},
  shared?: import("../../packages/rate-limiter/distributed.ts").Admission,
  reliability?: {
    secondary?: boolean;
    options?: Partial<Record<keyof Registry, Parameters<typeof pool>[1]>>;
    store?: ReturnType<typeof cache>;
    control?: ReturnType<typeof control>;
    metrics?: ReturnType<typeof import("./metrics.ts").telemetry>;
  },
) {
  function setup(name: keyof Registry) {
    const primary = registry[name];
    return pool(
      reliability?.secondary
        ? [primary, { ...primary, hostname: primary.hostname + "-b" }]
        : [primary],
      reliability?.options?.[name],
      (event) => {
        log(event);
        reliability?.control?.monitor.record(event);
        reliability?.metrics?.transition(event);
      },
    );
  }
  const pools = {
    users: setup("users"),
    products: setup("products"),
    orders: setup("orders"),
  };
  const checks = reliability ? Object.values(pools).map((p) => p.start()) : [];
  const quotas = {
    users: createLimiter(settings),
    orders: createLimiter(settings),
    products: createLimiter(settings),
  };
  const app = express();
  app.disable("x-powered-by");
  const plane = reliability?.control;
  if (plane && reliability?.store) {
    checks.push(plane.monitor.attach(pools, reliability.store));
    app.use("/control/v1", plane.router);
  }
  const agent = new Agent({
    keepAlive: true,
    maxSockets: 64,
    maxFreeSockets: 8,
  });
  app.use(async (req, res) => {
    const id = randomUUID(),
      start = performance.now();
    let failure: number | undefined;
    const metrics = req.path.startsWith("/api/")
      ? reliability?.metrics
      : undefined;
    metrics?.active.inc();
    const meta: {
      keyId?: string;
      routeId?: string;
      service?: string;
      dispatch?: number;
    } = {};
    const context: { route?: string; instance?: string; cache?: string } = {};
    res.setHeader("x-request-id", id);
    res.once("close", () => {
      const event = {
        id,
        ...context,
        method: req.method,
        status: failure ?? (res.writableFinished ? res.statusCode : 499),
        ms: Math.round((performance.now() - start) * 1000) / 1000,
        upstreamMs:
          meta.dispatch === undefined
            ? undefined
            : Math.round((performance.now() - meta.dispatch) * 1000) / 1000,
      };
      log(event);
      metrics?.active.dec();
      metrics?.complete(
        { ...event, keyId: meta.keyId, routeId: meta.routeId },
        meta.service,
      );
      if (req.path.startsWith("/api/")) plane?.monitor.record(event);
    });
    function fail(status: number) {
      failure = status;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // Avoid resetting a still-uploading client before it receives the 413.
      if (status === 413 && Number(req.headers["content-length"]) <= 2 * max) {
        const drain = setTimeout(() => req.destroy(), 2000);
        req.once("end", () => clearTimeout(drain));
        req.once("close", () => clearTimeout(drain));
        req.resume();
      } else res.setHeader("connection", "close");
      res.status(status).json({ status, requestId: id });
    }
    const path = req.originalUrl.split("?")[0]!;
    if (
      !/^\/[a-zA-Z0-9_./~-]*$/.test(path) ||
      path.includes("//") ||
      path.split("/").some((p) => p === "." || p === "..")
    )
      return fail(400);
    if (path === "/health" || path === "/ready") {
      res.json({ ok: true });
      return;
    }
    const demo = table.match(path);
    let managed;
    if (!demo && plane && path.startsWith("/api/v1/")) {
      try {
        managed = await plane.resolve(req, path);
      } catch (error) {
        if (!(error instanceof Denied))
          log({
            id,
            event: "route_lookup_failed",
            code:
              error instanceof Error &&
              "code" in error &&
              typeof error.code === "string" &&
              /^[A-Z0-9_]{3,24}$/.test(error.code)
                ? error.code
                : "unavailable",
          });
        return fail(error instanceof Denied ? error.status : 503);
      }
    }
    const route = managed ?? demo;
    if (!route) return fail(404);
    context.route = route.prefix;
    meta.service = route.service;
    meta.routeId = managed?.routeId;
    if (managed && "key" in managed.subject) meta.keyId = managed.subject.key;
    if (!route.methods.some((m) => m === req.method)) {
      res.setHeader("allow", route.methods.join(", "));
      return fail(405);
    }
    if (Number(req.headers["content-length"]) > max) return fail(413);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once("close", cancel);
    const budget = route.timeout - (performance.now() - start);
    let result;
    const finishAdmission = metrics?.admission.startTimer();
    try {
      result = shared
        ? await shared(
            {
              service: route.service,
              ...managed?.subject,
              ip: req.socket.remoteAddress,
              endpoint: req.method + " " + route.prefix,
            },
            controller.signal,
            budget,
          )
        : await quotas[route.service](controller.signal, budget);
      if (!result) metrics?.failed.inc();
    } catch {
      metrics?.failed.inc();
      if (!res.destroyed) return fail(503);
      return;
    } finally {
      finishAdmission?.();
    }
    res.off("close", cancel);
    if (res.destroyed || req.aborted) return;
    if (result) {
      const seconds = Math.ceil(result.resetMs / 1000);
      res.setHeader("RateLimit-Limit", result.limit);
      res.setHeader("RateLimit-Remaining", result.remaining);
      res.setHeader("RateLimit-Reset", seconds);
      if (!result.allowed) {
        res.setHeader("Retry-After", Math.max(1, seconds));
        res.setHeader("Cache-Control", "no-store");
        return fail(429);
      }
    } else res.setHeader("RateLimit-Status", "bypass");
    const store = managed ? undefined : reliability?.store;
    const available = route.timeout - (performance.now() - start);
    let entry;
    if (store && available > 300) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        entry = await Promise.race([
          store.lookup(req, route.service, available),
          new Promise<undefined>((resolve) => {
            timeout = setTimeout(
              () => resolve(undefined),
              Math.min(500, available / 2),
            );
          }),
        ]);
      } catch {
        entry = undefined;
      } finally {
        clearTimeout(timeout);
      }
      context.cache = entry?.body ? "HIT" : entry?.commit ? "MISS" : "BYPASS";
      res.setHeader("x-cache", context.cache);
    }
    let save = entry?.commit;
    res.once("close", () => {
      if (save) void save();
    });
    if (res.destroyed) {
      if (save) void save();
      return;
    }
    if (entry?.body) {
      res.setHeader("content-type", "application/json");
      res.end(entry.body);
      return;
    }
    const remaining = route.timeout - (performance.now() - start);
    if (remaining <= 0) return fail(504);
    const group = pools[route.service];
    const lease = group.select(req.socket.remoteAddress ?? id);
    if (!lease) {
      res.setHeader("retry-after", "1");
      return fail(503);
    }
    context.instance = lease.target.hostname;
    meta.dispatch = performance.now();
    let successful: boolean | undefined;
    const upstream = request({
      ...lease.target,
      agent,
      path: req.originalUrl,
      method: req.method,
      headers: { ...clean(req.headers, true), "x-request-id": id },
    });
    let bytes = 0,
      stopped = false;
    const limit = new Transform({
      transform(data, _, cb) {
        bytes += data.length;
        if (bytes > max) cb(Error("size"));
        else cb(null, data);
      },
    });
    const timer = setTimeout(() => stop(504), remaining);
    const connect = setTimeout(() => stop(504), group.connectMs);
    upstream.once("socket", (socket) => {
      if (socket.connecting)
        socket.once("connect", () => clearTimeout(connect));
      else clearTimeout(connect);
    });
    function stop(status?: number) {
      if (stopped) return;
      stopped = true;
      clearTimeout(connect);
      lease?.finish(status === 502 || status === 504 ? false : successful);
      clearTimeout(timer);
      req.unpipe(limit);
      limit.destroy();
      if (!upstream.writableFinished || !res.writableFinished)
        upstream.destroy();
      if (status && !res.destroyed) fail(status);
    }
    res.once("close", () => stop());
    req.once("error", () => stop());
    limit.once("error", () => stop(413));
    upstream.once("error", () => stop(502));
    upstream.once("response", (reply) => {
      reply.once("error", () => stop(502));
      if (stopped) {
        reply.destroy();
        return;
      }
      reply.once("end", () => {
        successful = (reply.statusCode ?? 502) < 500;
      });
      if (save && capture(reply, save)) save = undefined;
      res.writeHead(reply.statusCode ?? 502, clean(reply.headers));
      reply.pipe(res);
    });
    req.pipe(limit).pipe(upstream);
  });
  const server = createServer(
    { headersTimeout: 10000, requestTimeout: 60000 },
    app,
  );
  server.once("close", () => {
    checks.forEach(clearInterval);
    agent.destroy();
  });
  return server;
}
