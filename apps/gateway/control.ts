import express, {
  type Request,
  type Response,
  type ErrorRequestHandler,
} from "express";
import { hash, verify, Algorithm } from "@node-rs/argon2";
import type { Pool } from "pg";
import { z } from "zod";
import {
  Denied,
  identity,
  transaction,
  digest,
  audit,
  generateKey,
  type Actor,
} from "./identity.ts";
import { services } from "./routes.ts";
import type { Admission } from "../../packages/rate-limiter/distributed.ts";
const credentials = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(12).max(128),
  })
  .strict();
const route = z
  .object({
    prefix: z
      .string()
      .regex(/^\/api\/v1\/[a-z0-9-]{1,64}$/)
      .refine((p) => !services.some((s) => p === "/api/v1/" + s)),
    service: z.enum(services),
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
    auth: z.enum(["key", "jwt", "either"]).default("either"),
    timeout: z.number().int().min(10).max(60000).default(5000),
  })
  .strict();
const cookie = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.COOKIE_SECURE === "true",
  path: "/control/v1/auth",
};
const selectRoute =
  "select r.id,r.path_pattern as prefix,r.method,r.auth_mode as auth,r.timeout_ms as timeout,r.enabled,s.name as service from api_routes r join backend_services s on s.id=r.service_id";
export function control(
  db: Pool,
  secret: string,
  throttle: Admission,
  monitor: ReturnType<typeof import("./console.ts").monitor>,
) {
  const tokens = identity(db, secret);
  const router = express.Router();
  router.use(
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      if (
        req.method !== "GET" &&
        (!req.is("application/json") ||
          req.get("x-gateflow") !== "1" ||
          req.get("sec-fetch-site") === "cross-site")
      )
        throw new Denied(403);
      next();
    },
    express.json({ limit: "16kb", inflate: false }),
  );
  router.use("/auth", async (req, res, next) => {
    const result = await throttle(
      { ip: req.socket.remoteAddress },
      new AbortController().signal,
      1000,
    );
    if (!result?.allowed) {
      res.set(
        "retry-after",
        String(Math.ceil((result?.resetMs ?? 1000) / 1000)),
      );
      throw new Denied(429);
    }
    next();
  });
  router.post("/auth/register", async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const passwordHash = await hash(password, {
      algorithm: Algorithm.Argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
    await transaction(db, async (tx) => {
      const user = (
        await tx.query(
          "insert into users(email,password_hash) values($1,$2) returning id",
          [email, passwordHash],
        )
      ).rows[0].id;
      const org = (
        await tx.query(
          "insert into organization_members(user_id,organization_id,role) select $1,id,'developer' from organizations where slug='local-demo' returning organization_id",
          [user],
        )
      ).rows[0].organization_id;
      await audit(tx, { org, user, role: "developer" }, "register", user);
    });
    res.status(201).json({ role: "developer" });
  });
  function session(
    res: Response,
    pair: { refresh: string; accessToken: string },
  ) {
    res
      .cookie("gf_refresh", pair.refresh, { ...cookie, maxAge: 604800000 })
      .json({ accessToken: pair.accessToken });
  }
  router.post("/auth/login", async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const row = (
      await db.query(
        "select id,password_hash from users where email=$1 and enabled",
        [email],
      )
    ).rows[0];
    if (!row || !(await verify(row.password_hash, password)))
      throw new Denied();
    session(res, await transaction(db, (tx) => tokens.issue(tx, row.id)));
  });
  router.post(["/auth/refresh", "/auth/logout"], async (req, res) => {
    const token = req.headers.cookie?.match(
      /(?:^|;\s*)gf_refresh=([^;]+)/,
    )?.[1];
    if (!token) throw new Denied();
    const logout = req.path.endsWith("logout");
    const pair = await tokens.rotate(token, logout);
    if (pair) return session(res, pair);
    res.clearCookie("gf_refresh", cookie);
    if (!logout) throw new Denied();
    res.sendStatus(204);
  });
  router.use(async (req, res, next) => {
    res.locals.actor = await tokens.actor(req.get("authorization"));
    next();
  });
  const who = (res: Response): Actor => res.locals.actor;
  function admin(res: Response) {
    const a = who(res);
    if (a.role !== "admin") throw new Denied(403);
    return a;
  }
  router.get("/snapshot", (_, res) => {
    res.json(monitor.snapshot(who(res).role === "admin"));
  });
  router.get("/history", async (req, res) => {
    const { org } = admin(res);
    const cursor = z.uuid().optional().parse(req.query.before);
    const kind = z
      .enum(["requests", "circuits"])
      .default("requests")
      .parse(req.query.kind);
    const table =
      kind === "requests" ? "request_logs" : "circuit_breaker_events";
    const columns =
      kind === "requests"
        ? 'e.request_id as id,e.route_prefix as route,e.method,e.status_code as status,e.latency_ms as ms,e.upstream_ms as "upstreamMs",e.cache_result as cache,e.api_key_id as "keyId"'
        : 'e.previous_state as "from",e.new_state as "to",e.reason';
    const { rows } = await db.query(
      `select e.id as cursor, e.gateway_id as gateway, i.authorized_target as instance, (extract(epoch from e.created_at)*1000)::float as time,${columns} from ${table} e left join service_instances i on e.instance_id=i.id
    where e.organization_id=$1 and ($2::uuid is null or (e.created_at,e.id)<(select created_at,id from ${table} where organization_id=$1 and id=$2))
    order by e.created_at desc,e.id desc limit 51`,
      [org, cursor],
    );
    res.json({
      items: rows.slice(0, 50),
      next: rows.length > 50 ? rows[49].cursor : null,
    });
  });
  router.get("/analytics", async (req, res) => {
    const { org } = admin(res);
    const minutes = z.coerce
      .number()
      .int()
      .min(1)
      .max(60)
      .default(15)
      .parse(req.query.minutes);
    const query =
      " from request_logs where organization_id=$1 and created_at>=now()-$2::int*interval '1 minute'";
    const args = [org, minutes];
    const totals = (
      await db.query(
        `select count(*)::int as total,count(*) filter(where status_code between 200 and 399)::int as successful,count(*) filter(where status_code>=400)::int as failed,count(*) filter(where status_code=429)::int as limited,avg(latency_ms) as mean, percentile_cont(array[.5,.95,.99]) within group(order by latency_ms) as percentiles,avg((cache_result='HIT')::int) filter(where cache_result in ('HIT','MISS')) as "hitRatio" ` +
          query,
        args,
      )
    ).rows[0];
    const breakdown = await db.query(
      'select gateway_id as gateway,route_prefix as route,api_key_id as "keyId",count(*)::int as requests' +
        query +
        " group by gateway_id,route_prefix,api_key_id order by requests desc limit 100",
      args,
    );
    res.json({ ...totals, minutes, breakdown: breakdown.rows });
  });
  router.patch("/settings", async (req, res) => {
    await monitor.save(admin(res), req.body);
    res.sendStatus(204);
  });
  router.get("/events", (_, res) => {
    res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    let ticks = 0;
    const timer = setInterval(() => {
      if (++ticks >= 25 || !res.write("data: refresh\n\n")) res.end();
    }, 2000);
    res.once("close", () => clearInterval(timer));
  });
  router.get("/me", (_, res) => {
    res.json(who(res));
  });
  router.get("/routes", async (_, res) => {
    res.json(
      (
        await db.query(
          selectRoute +
            " where r.organization_id=$1 order by r.path_pattern,r.method",
          [who(res).org],
        )
      ).rows,
    );
  });
  router.post("/routes", async (req, res) => {
    const a = admin(res),
      r = route.parse(req.body);
    const id = await transaction(db, async (tx) => {
      const row = (
        await tx.query(
          "insert into api_routes(organization_id,service_id,path_pattern,method,auth_mode,timeout_ms) select $1,id,$3,$4,$5,$6 from backend_services where organization_id=$1 and name=$2 returning id",
          [a.org, r.service, r.prefix, r.method, r.auth, r.timeout],
        )
      ).rows[0];
      if (!row) throw new Denied(400);
      await tx.query(
        "update configuration_versions set version=version+1,updated_at=now() where organization_id=$1",
        [a.org],
      );
      await audit(tx, a, "route.create", row.id);
      return row.id;
    });
    res.status(201).json({ id });
  });
  router.patch("/routes/:id", async (req, res) => {
    const a = admin(res),
      id = z.uuid().parse(req.params.id);
    const patch = z
      .object({
        enabled: z.boolean().optional(),
        timeout: z.number().int().min(10).max(60000).optional(),
        auth: z.enum(["either", "jwt", "key"]).optional(),
      })
      .strict()
      .parse(req.body);
    await transaction(db, async (tx) => {
      const changed = await tx.query(
        "update api_routes set enabled=coalesce($3,enabled),timeout_ms=coalesce($4,timeout_ms),auth_mode=coalesce($5,auth_mode) where organization_id=$1 and id=$2",
        [a.org, id, patch.enabled, patch.timeout, patch.auth],
      );
      if (!changed.rowCount) throw new Denied(404);
      await tx.query(
        "update configuration_versions set version=version+1,updated_at=now() where organization_id=$1",
        [a.org],
      );
      await audit(tx, a, "route.update", id);
    });
    res.sendStatus(204);
  });
  router.get("/audit", async (req, res) => {
    const a = admin(res);
    res.json(
      (
        await db.query(
          "select id,created_at,actor_id,action,resource_id from audit_logs where organization_id=$1 order by created_at desc,id limit 50 offset $2",
          [
            a.org,
            z.coerce
              .number()
              .int()
              .min(0)
              .max(100000)
              .default(0)
              .parse(req.query.offset),
          ],
        )
      ).rows,
    );
  });
  router.get("/keys", async (_, res) => {
    const a = who(res);
    res.json(
      (
        await db.query(
          "select id,prefix,user_id,expires_at,revoked_at,last_used_at,usage_count from api_keys where organization_id=$1 and (user_id=$2 or $3) order by created_at desc",
          [a.org, a.user, a.role === "admin"],
        )
      ).rows,
    );
  });
  router.post(["/keys", "/keys/:id/rotate"], async (req, res) => {
    const a = who(res),
      key = generateKey();
    const old = req.params.id ? z.uuid().parse(req.params.id) : null;
    const data = old
      ? null
      : z
          .object({
            routes: z.array(z.uuid()).min(1).max(50),
            days: z.number().int().min(1).max(365).default(30),
          })
          .strict()
          .parse(req.body);
    const id = await transaction(db, async (tx) => {
      let owner = a.user,
        expires = new Date(Date.now() + (data?.days ?? 30) * 86400000);
      if (old) {
        const prev = (
          await tx.query(
            "update api_keys set revoked_at=now() where id=$1 and organization_id=$2 and (user_id=$3 or $4) and revoked_at is null and expires_at>now() returning user_id,expires_at",
            [old, a.org, a.user, a.role === "admin"],
          )
        ).rows[0];
        if (!prev) throw new Denied(404);
        owner = prev.user_id;
        expires = prev.expires_at;
      }
      const id = (
        await tx.query(
          "insert into api_keys(organization_id,user_id,prefix,key_hash,expires_at) values($1,$2,$3,$4,$5) returning id",
          [a.org, owner, key.slice(0, 11), digest(key), expires],
        )
      ).rows[0].id;
      if (old)
        await tx.query(
          "insert into api_key_routes(organization_id,api_key_id,route_id) select organization_id,$1,route_id from api_key_routes where api_key_id=$2",
          [id, old],
        );
      else {
        const grants = await tx.query(
          "insert into api_key_routes(organization_id,api_key_id,route_id) select organization_id,$1,id from api_routes where organization_id=$2 and enabled and auth_mode in ('key','either') and id=any($3::uuid[])",
          [id, a.org, data!.routes],
        );
        if (grants.rowCount !== data!.routes.length) throw new Denied(400);
      }
      await audit(tx, a, old ? "key.rotate" : "key.create", id);
      return id;
    });
    res.status(201).json({ id, key });
  });
  router.delete("/keys/:id", async (req, res) => {
    const a = who(res),
      id = z.uuid().parse(req.params.id);
    await transaction(db, async (tx) => {
      if (
        !(
          await tx.query(
            "update api_keys set revoked_at=now() where id=$1 and organization_id=$2 and (user_id=$3 or $4) and revoked_at is null",
            [id, a.org, a.user, a.role === "admin"],
          )
        ).rowCount
      )
        throw new Denied(404);
      await audit(tx, a, "key.revoke", id);
    });
    res.sendStatus(204);
  });
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) return _next(err);
    const status =
      err instanceof Denied
        ? err.status
        : err instanceof z.ZodError || err.type === "entity.parse.failed"
          ? 400
          : err.code === "23505"
            ? 409
            : err.status === 413
              ? 413
              : 503;
    res.status(status).json({ status });
  };
  router.use(errors);
  async function resolve(req: Request, path: string) {
    const prefix = path.split("/").slice(0, 4).join("/");
    const r = (
      await db.query(
        selectRoute +
          " join organizations o on o.id=r.organization_id where o.slug='local-demo' and r.path_pattern=$1 and r.method=$2 and r.enabled",
        [prefix, req.method],
      )
    ).rows[0];
    if (!r) return;
    const service = z.enum(services).parse(r.service);
    const api = req.get("x-api-key");
    let subject;
    if (api) {
      if (req.get("authorization") || r.auth === "jwt") throw new Denied(403);
      const key = (
        await db.query(
          `update api_keys k set last_used_at=now(),usage_count=usage_count+1 from users u where k.user_id=u.id and u.enabled and k.key_hash=$1 and k.revoked_at is null and k.expires_at>now() and exists(select 1 from api_key_routes g where g.route_id=$2 and g.api_key_id=k.id) returning k.id as key,k.user_id as "user",k.organization_id as organization`,
          [digest(api), r.id],
        )
      ).rows[0];
      if (!key) throw new Denied();
      subject = {
        key: key.key as string,
        user: key.user as string,
        organization: key.organization as string,
      };
    } else {
      const a = await tokens.actor(req.get("authorization"));
      if (r.auth === "key") throw new Denied(403);
      subject = { user: a.user, organization: a.org };
    }
    return {
      subject,
      routeId: String(r.id),
      service,
      prefix,
      methods: [req.method],
      timeout: Number(r.timeout),
    };
  }
  return { router, resolve, monitor };
}
