import { createServer } from "node:http";
import { services } from "../apps/gateway/routes.ts";
const name = process.env.SERVICE;
const index = services.findIndex((s) => s === name);
if (index < 0) throw Error("Unknown demo");
const server = createServer((req, res) => {
  const url = new URL(req.url!, "http://demo");
  const id = req.headers["x-request-id"];
  if (id) res.setHeader("x-request-id", id);
  res.setHeader("x-service", name!);
  res.setHeader("x-instance", process.env.INSTANCE ?? name!);
  if (url.pathname === "/health") return res.end("ok");
  if (req.method === "POST") {
    res.setHeader("content-type", "application/octet-stream");
    req.pipe(res);
    return;
  }
  res.setHeader("content-type", "application/json");
  if (name === "products" && url.pathname === "/api/v1/products/catalog") {
    res.setHeader("cache-control", "public");
    return res.end(
      JSON.stringify({
        service: name,
        items: ["Notebook", "Pencil"],
        query: [...url.searchParams],
      }),
    );
  }
  if (url.pathname.endsWith("/missing")) res.statusCode = 404;
  res.end(
    JSON.stringify({
      service: name,
      path: url.pathname,
      query: [...url.searchParams],
      requestId: id,
    }),
  );
});
server.listen(4001 + index);
process.on("SIGTERM", () => server.close());
