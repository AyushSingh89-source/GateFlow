import { z } from "zod";
const port = z.coerce.number().int().min(1).max(65535);
export const schema = z
  .object({
    POSTGRES_PASSWORD: z.string().regex(/^[a-f0-9]{64}$/),
    PG_PORT: port.default(55432),
    REDIS_PORT: port.default(56379),
  })
  .refine((x) => x.PG_PORT !== x.REDIS_PORT);
export function config() {
  process.loadEnvFile();
  const parsed = schema.safeParse(process.env);
  if (!parsed.success)
    throw Error("Invalid GateFlow database credentials or ports");
  return {
    pg: {
      host: "127.0.0.1",
      port: parsed.data.PG_PORT,
      database: "gateflow",
      user: "gateflow",
      password: parsed.data.POSTGRES_PASSWORD,
      connectionTimeoutMillis: 5000,
    },
    redisPort: parsed.data.REDIS_PORT,
  };
}
