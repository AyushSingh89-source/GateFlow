import { test, expect } from "vitest";
const base = "http://127.0.0.1:8080";
test.each([
  "audit",
  "history",
  "analytics",
  "events",
  "snapshot",
  "keys",
  "routes",
  "me",
])("control endpoint %s requires authentication", async (path) => {
  const reply = await fetch(base + "/control/v1/" + path, {
    redirect: "error",
  });
  expect(reply.status).toBe(401);
  expect(reply.headers.get("cache-control")).toBe("no-store");
  expect(await reply.json()).toEqual({ status: 401 });
});
test("reject cross-site session mutation and unsupported content types", async () => {
  const url = base + "/control/v1/auth/logout";
  for (const headers of [
    new Headers({
      "Sec-Fetch-Site": "cross-site",
      "X-GateFlow": "1",
      "Content-Type": "application/json",
    }),
    new Headers({ "X-GateFlow": "1", "Content-Type": "text/plain" }),
  ]) {
    const response = await fetch(url, { method: "POST", headers, body: "{}" });
    expect(response.status).toBe(403);
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
  }
});
test("size limits and safe metadata apply at public boundary", async () => {
  const response = await fetch(base + "/control/v1/auth/register", {
    method: "POST",
    headers: { "x-gateflow": "1", "content-type": "application/json" },
    body: JSON.stringify({ padding: "x".repeat(17000) }),
  });
  expect(response.status).toBe(413);
  expect(await response.json()).toEqual({ status: 413 });
  const r = await fetch(base + "/metrics");
  expect(r.status).toBe(404);
  const key = "disposable-test-value";
  const request = await fetch(base + "/api/v1/products/catalog", {
    headers: { "x-api-key": key, "x-request-id": key },
  });
  expect(request.headers.get("x-cache")).toBe("BYPASS");
  expect(request.headers.get("x-request-id")).not.toBe(key);
  expect(await request.text()).not.toContain(key);
});
