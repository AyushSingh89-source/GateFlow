import { test, expect } from "@playwright/test";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { config } from "../packages/config/index.ts";
test("dashboard workflows", async ({ page }) => {
  test.setTimeout(120000);
  const db = new Client(config().pg);
  await db.connect();
  const run = randomUUID(),
    email = run + "@example.invalid",
    password = randomUUID(),
    prefix = "/api/v1/test-" + run;
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const click = async (name: string) =>
    page.getByRole("button", { name, exact: true }).click({ timeout: 10000 });
  const go = async (name: string) => {
    await page
      .getByRole("link", { name, exact: true })
      .click({ timeout: 10000 });
    await expect(
      page.getByRole("heading", { name, exact: true, level: 1 }),
    ).toBeVisible();
  };
  try {
    await page.goto("http://127.0.0.1:5173");
    await expect(page.getByText("Welcome back")).toBeVisible({
      timeout: 15000,
    });
    await page.screenshot({ path: "test-results/login.png" });
    await click("Create account");
    await page.getByLabel("Email address").fill(email);
    await page.locator("input[name=password]").fill(password);
    await click("Create account");
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({
      timeout: 12000,
    });
    await go("API routes");
    await expect(page.getByText(/Developer access/)).toBeVisible();
    await db.query(
      "update organization_members set role='admin' where user_id=(select id from users where email=$1)",
      [email],
    );
    await page.reload();
    await page
      .getByPlaceholder("/api/v1/team-orders")
      .fill(prefix, { timeout: 15000 });
    await click("Create route");
    await expect(page.getByText("GET " + prefix)).toBeVisible();
    await go("API keys");
    await page
      .locator("select[name=route]")
      .selectOption({ label: "GET " + prefix });
    await click("Create key");
    await expect(page.locator("code")).toBeVisible();
    const credential = await page.locator("code").innerText();
    await click("Dismiss");
    await go("Overview");
    const response = await page.request.get("http://127.0.0.1:8080" + prefix, {
      headers: { "x-api-key": credential },
    });
    expect(response.status()).toBe(200);
    await expect(page.getByText("Live", { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await page.screenshot({
      path: "test-results/overview.png",
      fullPage: true,
    });
    await go("Request logs");
    await page.getByPlaceholder("Filter by route, status or ID").fill(prefix);
    await expect(page.getByText(prefix, { exact: true })).toBeVisible({
      timeout: 8000,
    });
    for (const name of [
      "Live traffic",
      "Services",
      "Rate limits",
      "Load balancing",
      "Circuit breakers",
      "Cache",
      "System health",
      "Settings",
      "Playground",
    ])
      await go(name);
    await click("Run simulation");
    await expect(page.getByText(/fixed · 5 accepted/)).toBeVisible();
    await click("Change theme");
    await page.setViewportSize({ width: 390, height: 844 });
    await click("Menu");
    await go("Overview");
    await expect(page.getByText("Request volume")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: "test-results/mobile.png", fullPage: true });
    await click("Menu");
    await click("Sign out");
    await expect(page.getByText("Welcome back")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    const id = (await db.query("select id from users where email=$1", [email]))
      .rows[0]?.id;
    if (id) {
      await db.query("begin");
      await db.query(
        "delete from api_key_routes where api_key_id in(select id from api_keys where user_id=$1)",
        [id],
      );
      await db.query("delete from api_routes where path_pattern=$1", [prefix]);
      await db.query("delete from audit_logs where actor_id=$1", [id]);
      for (const table of [
        "refresh_tokens",
        "api_keys",
        "organization_members",
      ])
        await db.query("delete from " + table + " where user_id=$1", [id]);
      await db.query("delete from users where id=$1", [id]);
      await db.query("commit");
    }
    await db.end();
  }
});
