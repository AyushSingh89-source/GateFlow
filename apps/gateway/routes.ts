import { z } from "zod";
export const services = ["users", "orders", "products"] as const;
export type Service = (typeof services)[number];
export type Registry = Record<Service, { hostname: string; port: number }>;
const rule = z
  .object({
    prefix: z.string().regex(/^\/api\/v1\/[a-z0-9-]+$/),
    service: z.enum(services),
    methods: z
      .array(z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]))
      .min(1),
    timeout: z.number().int().min(10).max(60000),
  })
  .strict();
export function routes(timeout = 5000) {
  let current = new Map<string, z.infer<typeof rule>>();
  function replace(input: unknown) {
    const next = new Map<string, z.infer<typeof rule>>();
    for (const r of rule.array().parse(input)) {
      if (next.has(r.prefix)) throw Error("Duplicate prefix");
      next.set(r.prefix, r);
    }
    current = next;
  }
  replace(
    services.map((service) => ({
      service,
      prefix: "/api/v1/" + service,
      methods: ["GET", "HEAD", "POST"],
      timeout,
    })),
  );
  return {
    replace,
    match: (path: string) => current.get(path.split("/").slice(0, 4).join("/")),
  };
}
