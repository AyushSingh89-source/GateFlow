# GateFlow

**A TypeScript API gateway with distributed rate limiting, traffic routing and a live operations console.**

When two gateway replicas accept traffic for the same client, each can independently admit an entire quota. GateFlow evaluates the applicable policies in one Redis Lua operation. A rejection under one policy leaves the other allowances intact.

[Quick start](#quick-start) · [System design](docs/ARCHITECTURE.md) · [OpenAPI](docs/openapi.json) · [Measured results](docs/BENCHMARKS.md) · [Interview guide](docs/INTERVIEW_QUESTIONS.md)

![GateFlow console showing measured local requests, latency, HTTP status distribution and backend health](docs/screenshots/overview.png)

[Sign-in screen](docs/screenshots/login.png) · [Mobile layout](docs/screenshots/mobile.png) · [Console guide](docs/DASHBOARD.md)

## Quick start

Use Docker Desktop with Linux containers, Node.js 22.19 and pnpm 11.25. Run from the repository root. Use a private local development machine. No paid services are required.

```sh
pnpm install --frozen-lockfile
node scripts/init.mjs
docker compose up --build --wait
```

Open [the console](http://127.0.0.1:5173), create a developer account and try a [product request](http://127.0.0.1:8080/api/v1/products/42?color=blue). The stack runs migrations, seeds three services and starts a single gateway. The initializer adds missing secrets to the ignored .env file. Keep this file with the database volume. The example file documents settings and has no usable passwords.

To administer the local workspace, promote only an account you just created and control. Replace the example with its actual email and sign in again.

```sh
pnpm exec tsx scripts/promote.ts "your-registered-email"
```

### Full local stack

```sh
docker compose -f compose.yaml -f compose.distributed.yaml -f compose.ingress.yaml -f compose.monitoring.yaml --profile distributed up --build --wait
```

| Local endpoint                                                                          | Purpose                                                       |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [Dashboard](http://127.0.0.1:5173)                                                      | React console, account management, activity and simulator     |
| [API reference and ingress](http://127.0.0.1:8082)                                      | Swagger UI and round-robin entry point for both gateways      |
| [Gateway A](http://127.0.0.1:8080/health) and [Gateway B](http://127.0.0.1:8081/health) | Direct replica access                                         |
| [Grafana](http://127.0.0.1:3001/d/gateflow-cluster)                                     | 14 panels. Initial admin password is GRAFANA_PASSWORD in .env |
| [Prometheus](http://127.0.0.1:9090/targets)                                             | Scrape targets and metric queries                             |

Use [deployment instructions](docs/DEPLOYMENT.md) for smaller configurations, shutdown and troubleshooting.

## Architecture

```mermaid
flowchart LR
  Clients --> N[NGINX ingress]
  N --> A[Gateway A]
  N --> B[Gateway B]
  UI[React console] --> A
  A & B --> R[(Redis)]
  A & B --> P[(PostgreSQL)]
  A & B --> U[Users x2] & O[Orders x2] & C[Products x2]
  Prometheus --> A & B
  Grafana --> Prometheus
```

### Request lifecycle

```mermaid
flowchart LR
  Match --> Access[Validate credentials when required] --> Quota{All quotas allow?}
  Quota -->|No| Limited[429 and retry headers]
  Quota -->|Yes| Cache{Public cache hit?}
  Cache -->|Yes| Reply
  Cache -->|No| Healthy[Eligible nodes] --> Balance --> Stream[Stream upstream] --> Reply
  Limited & Reply --> Metrics[Metrics and queued history]
```

### Core data relationships

```mermaid
erDiagram
  USERS ||--o{ MEMBERS : joins
  ORGANIZATIONS ||--o{ MEMBERS : contains
  MEMBERS ||--o{ API_KEYS : owns
  API_KEYS ||--o{ KEY_ROUTES : grants
  API_ROUTES ||--o{ KEY_ROUTES : permits
  BACKEND_SERVICES ||--o{ API_ROUTES : serves
  BACKEND_SERVICES ||--o{ SERVICE_INSTANCES : contains
  SERVICE_INSTANCES |o--o{ REQUEST_LOGS : handles
  API_ROUTES |o--o{ REQUEST_LOGS : records
```

[Complete 19-table relationship diagram](docs/ER.md) · [SQL migrations](database/migrations) · [Distributed admission design](docs/DISTRIBUTED.md)

## Engineering decisions

| Component          | Implementation                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Proxy              | Express 5, Node HTTP streams, bounded keep-alive pools, cancellation, request IDs and deadlines                         |
| Admission          | Fixed counter, exact sliding log, token credits and leaky reservations implemented directly in TypeScript and Redis Lua |
| Upstream selection | Round robin, smooth weighted scheduling, least connections with rotating ties and 128-point-per-node consistent hashing |
| Reliability        | Per-instance health probes and circuit breakers, no automatic application retries, bounded public response caching      |
| Identity           | Argon2id passwords, JWT access and rotating refresh tokens, hashed route-scoped API keys, transactional audits          |
| UI                 | React 19, Vite, Tailwind CSS, Radix-based controls, TanStack Query, Recharts and authenticated SSE                      |
| Telemetry          | prom-client, Prometheus, Grafana, PostgreSQL history, bounded asynchronous inserts                                      |
| Verification       | Vitest, real HTTP listeners and databases, Playwright, k6, GitHub Actions                                               |

See [algorithm costs](docs/ALGORITHMS.md), [backend recovery](docs/RELIABILITY.md), [administration endpoints](docs/ADMINISTRATION.md) and [monitoring](docs/OBSERVABILITY.md).

## Measured local behavior

Four virtual users ran 240 paced GET requests per case against a small product catalog. Both gateways were running. The single-gateway case directed all calls to one listener.

| Case                      | Completed calls/s | P50 ms | P95 ms | P99 ms |
| ------------------------- | ----------------: | -----: | -----: | -----: |
| Direct backend            |            608.76 |   0.76 |   1.36 |   1.83 |
| One gateway, token bucket |            399.45 |   3.51 |   8.23 |  18.71 |
| Two gateways              |            359.22 |   3.50 |  13.36 |  18.25 |
| Warm Redis cache          |            375.49 |   4.00 |   9.58 |  13.65 |

In three separate two-replica tests, fixed window, sliding window and token bucket each admitted 7 of 40 calls and returned 33 retryable 429 responses. A warm cache avoided 240 upstream calls. Throughput fell for this inexpensive origin. The [full report](docs/BENCHMARKS.md) includes hardware, all 17 cases, failure recovery, data files and limitations. These short runs do not estimate production capacity.

## Verify locally

Run against a dedicated local demo database. The browser and integration suites create and clean up temporary accounts and routes.

```sh
pnpm check
pnpm test
pnpm exec playwright install chromium
pnpm e2e
```

With the full stack running, enable TEST_REPLICA=yes to exercise managed access on the second listener. The following commands check monitoring, ingress and optional isolated k6 runs.

```sh
node scripts/verify-ingress.mjs
pnpm exec tsx scripts/observability.ts
node scripts/benchmark.mjs
node scripts/report.mjs
```

The benchmark uses isolated temporary storage and replaces the local result files. See [verification evidence](docs/VERIFICATION.md).

## Security, limitations and next steps

The demo prefixes are public. Protect private data in upstream services as well as at the gateway. Never attach a private backend to a public demo prefix. The application assumes a trusted development host and one demo organization. PostgreSQL is accessed synchronously for managed routes. Quotas depend on one Redis primary. Local circuit and connection counts can differ between replicas. Read the [threat model](docs/SECURITY.md) before adapting the stack.

Future work includes verified membership invitations, stronger tenant isolation, trusted ingress identity handling, replicated storage and longer controlled performance studies. [Learning notes](docs/LEARNING.md) explain the trade-offs with examples from the implementation.
