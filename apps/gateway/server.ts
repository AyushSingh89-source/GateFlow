import { gateway } from "./proxy.ts";
import { Pool } from "pg";
import { control } from "./control.ts";
import { monitor } from "./console.ts";
import { telemetry } from "./metrics.ts";
const connection = {
  host: "postgres",
  user: "gf_runtime",
  password: process.env.APP_PASSWORD,
  database: "gateflow",
  max: 8,
  connectionTimeoutMillis: 3500,
  statement_timeout: 2500,
};
const db = new Pool(connection);
const historyPool = new Pool({ ...connection, max: 2 });
historyPool.on("error", () => console.error("History connection unavailable"));
db.on("error", () => console.error("Database connection unavailable"));
import { cache } from "./cache.ts";
import { config } from "./pool.ts";
import { routes } from "./routes.ts";
import { z } from "zod";
import { distributed } from "../../packages/rate-limiter/distributed.ts";
const table = routes(
  z.coerce.number().int().default(5000).parse(process.env.TIMEOUT_MS),
);
const rules = process.env.RATE_POLICIES
  ? JSON.parse(process.env.RATE_POLICIES)
  : [
      {
        scope: "service",
        algorithm: process.env.RATE_ALGORITHM,
        quota: process.env.RATE_QUOTA,
        capacity: process.env.RATE_CAPACITY,
        windowMs: process.env.RATE_WINDOW_MS,
        maxWaitMs: process.env.RATE_MAX_WAIT_MS,
      },
      { scope: "organization", algorithm: "token", capacity: 300, quota: 300 },
      { scope: "user", algorithm: "token", capacity: 60, quota: 60 },
      { scope: "key", algorithm: "token", capacity: 30, quota: 30 },
    ];
const shared = distributed(
  "redis://redis:6379",
  rules,
  process.env.RATE_NAMESPACE,
  z.enum(["open", "closed"]).default("closed").parse(process.env.RATE_FAILURE),
  true,
);
const throttle = distributed(
  "redis://redis:6379",
  [{ scope: "ip", algorithm: "sliding", quota: 30 }],
  "auth",
);
void throttle.client
  .connect()
  .catch(() => console.error("Authentication limiter unavailable"));
void shared.client.connect().catch(() => console.error("Redis unavailable"));
const consoleState = monitor(db, shared);
const metrics = telemetry(
  db,
  historyPool,
  process.env.GATEWAY_ID ?? "gateway",
  z.coerce
    .number()
    .int()
    .min(1)
    .max(365)
    .default(7)
    .parse(process.env.HISTORY_DAYS),
  consoleState.snapshot,
);
const server = gateway(
  {
    users: { hostname: "users", port: 4001 },
    orders: { hostname: "orders", port: 4002 },
    products: { hostname: "products", port: 4003 },
  },
  table,
  undefined,
  {},
  shared.admit,
  {
    secondary: process.env.SECONDARY === "yes",
    metrics,
    control: control(
      db,
      process.env.JWT_SECRET ?? "",
      throttle.admit,
      consoleState,
    ),
    options: z
      .object({
        users: config.optional(),
        orders: config.optional(),
        products: config.optional(),
      })
      .strict()
      .parse(JSON.parse(process.env.POOLS || "{}")),
    store: cache(
      shared.client,
      z
        .record(z.string(), z.number().int().min(0).max(86400))
        .parse(
          JSON.parse(
            process.env.CACHE_ROUTES || '{"/api/v1/products/catalog":30}',
          ),
        ),
    ),
  },
);
await consoleState.sync();
shared.observeRedis(metrics.observeRedis);
metrics.http.listen(9464);
server.listen(3000);
for (const event of ["SIGINT", "SIGTERM"])
  process.on(event, () => {
    server.close(() => {
      shared.client.destroy();
      throttle.client.destroy();
      void metrics
        .close()
        .finally(() => Promise.all([db.end(), historyPool.end()]));
    });
    setTimeout(() => server.closeAllConnections(), 8000).unref();
  });
