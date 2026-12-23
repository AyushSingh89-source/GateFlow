import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const current = existsSync(".env") ? readFileSync(".env", "utf8") : "";
for (const name of [
  "POSTGRES_PASSWORD",
  "APP_PASSWORD",
  "JWT_SECRET",
  "GRAFANA_PASSWORD",
]) {
  if (!new RegExp("^" + name + "=", "m").test(current))
    appendFileSync(
      ".env",
      "\n" + name + "=" + randomBytes(32).toString("hex") + "\n",
      { mode: 0o600 },
    );
}
