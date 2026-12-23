# Administration dashboard

Open [GateFlow](http://127.0.0.1:5173) after starting Compose. Use the same address consistently for cookies. Registration creates a developer in the demo organization. Promote only an account you just registered and control, then sign in again.

```powershell
pnpm exec tsx scripts/promote.ts 'your-registered-email'
```

The frontend runs in its own Nginx container. It proxies only /control/ to the primary gateway. Secrets stay out of the frontend build. The access token resides in memory and the HTTP-only refresh cookie is rotated on reload. Use one active console tab during development to avoid simultaneous refreshes. See [administration](ADMINISTRATION.md) for authentication details.

## Operational views

Administrators can open Request logs for persistent cluster-wide history, P50/P95/P99, endpoint and key-ID breakdowns, and circuit transitions. See the [observability guide](OBSERVABILITY.md) for retention and measurement definitions.

Overview and Live traffic read the latest 500 primary-gateway API outcomes and breaker events. The time selector filters this bounded sample. Requests per second is the count divided by the selected interval. The error rate includes 4xx and 5xx including throttling. P95 uses nearest rank. With high traffic the buffer may cover only part of the interval. Restarting the gateway clears this view. These are not durable or cluster-wide analytics.

Authenticated SSE triggers a snapshot refresh every two seconds. Connections renew after about 50 seconds to recheck authentication. The fallback poll runs every four seconds when disconnected. Developers see redacted rows. No query strings, passwords, raw keys, body contents or request headers enter the activity feed. Cache counters cover process lifetime. System health uses the current gateway connection state and circuit states.

To generate real local requests, run the following from PowerShell.

```powershell
Invoke-RestMethod http://127.0.0.1:8080/api/v1/products
Invoke-RestMethod http://127.0.0.1:8080/api/v1/orders
```

## Configuration

- API routes creates protected aliases and toggles enabled state. The original public diagnostic prefixes are reserved.
- API keys supports a single route per new key in the UI. The API also supports multi-route grants. Save each key before leaving the page.
- Services can drain or resume an instance in the distributed overlay. Draining affects new selections and preserves in-flight requests. Circuit breakers show local state and recent failures.
- Rate limits edits existing scopes. Changing algorithms can start fresh counters. Load balancing edits strategy and weights. Cache controls TTL for the public catalog and invalidation of public cache entries.
- Settings shows user and organization details. The header theme switch persists on this device.
- Playground runs concurrent bursts through the local reference algorithms. Token refill after a burst is projected from capacity and refill rate. Simulation does not call the gateway.

Administrator changes are recorded in audit_logs. Persistent overrides are stored in configuration_versions.dashboard and reconciled every two seconds. Environment defaults apply where no override exists. The lightweight stack has only one instance per service.

## Development and tests

Use pnpm build for a local production build. To run Vite instead of the packaged dashboard, stop just the dashboard container first and run pnpm dev. For browser verification install Chromium with pnpm exec playwright install chromium and run pnpm e2e with Compose running. The browser test creates a temporary account, promotes it in the test database, exercises a protected route, checks mobile layout and deletes its records. Use a dedicated local demo database. Screenshots go to test-results.
