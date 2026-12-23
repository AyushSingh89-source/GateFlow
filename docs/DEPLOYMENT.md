# Deployment runbook

## Prerequisites

Use Docker Desktop in Linux container mode with Compose supporting YAML reset tags. The verified environment used Docker 29.10.2, Compose 5.8.1, Node 22.19 and pnpm 11.25. On an 8 GB laptop prefer the base stack for regular work. The full configuration is memory intensive. Build only the services you need.

Run all commands inside GateFlow. For a new checkout or extracted archive, install dependencies with pnpm install --frozen-lockfile and run node scripts/init.mjs. This creates missing random credentials in .env. Never commit that file. Replacing existing passwords does not update initialized volumes.

## Start and stop

Base stack with dashboard, one gateway and three demo instances

```sh
docker compose up --build --wait
docker compose ps
docker compose down
```

Distributed stack with two gateway replicas, six backend containers and local Swagger UI

```sh
docker compose -f compose.yaml -f compose.distributed.yaml -f compose.ingress.yaml --profile distributed up --build --wait
```

Full stack including Grafana and Prometheus

```sh
docker compose -f compose.yaml -f compose.distributed.yaml -f compose.ingress.yaml -f compose.monitoring.yaml --profile distributed up --build --wait
docker compose -f compose.yaml -f compose.distributed.yaml -f compose.ingress.yaml -f compose.monitoring.yaml --profile distributed ps
```

Use the same files to stop the stack before changing configurations.

```sh
docker compose -f compose.yaml -f compose.distributed.yaml -f compose.ingress.yaml -f compose.monitoring.yaml --profile distributed down
```

Named volumes persist after down. Removing volumes destroys stored data. The migration container should exit successfully. It takes an advisory lock, checks migration digests, seeds the workspace and grants the runtime role its database privileges. Do not edit applied migrations. Back up and test a restore before applying schema changes to important data.

## Verify a clean installation

1. GET http://127.0.0.1:8080/health and /ready. These are process-level checks. Confirm a real /api/v1/products request separately.
2. Register a local developer and promote the verified account via the [administrator guide](ADMINISTRATION.md). Login credentials for Grafana are independent of GateFlow.
3. Open http://127.0.0.1:8082 and inspect the OpenAPI operations. The browser uses the same origin for control and data calls. The UI disables remote schema validation. Use only local test credentials. Mutations change actual application state.
4. Check both [Prometheus targets](http://127.0.0.1:9090/targets) and the [Grafana dashboard](http://127.0.0.1:3001/d/gateflow-cluster). A rate graph needs at least two observations.
5. Install the Chromium test browser with pnpm exec playwright install chromium. In PowerShell use the following after starting all services.

```powershell
$env:TEST_REPLICA = 'yes'
pnpm check
pnpm test
pnpm e2e
node scripts/verify-ingress.mjs
pnpm exec tsx scripts/observability.ts
```

## Troubleshooting

- Port conflicts can involve 5173, 8080, 8081, 8082, 9090, 3001, 55432 and 56379. The last two are configurable using PG_PORT and REDIS_PORT.
- If a dependency fails, inspect docker compose logs migrate gateway postgres redis. Check the original .env matches initialized storage.
- HTTP 429 from the session API can result from repeated logins behind the same local proxy. Respect Retry-After. Clear a stale session by signing in again.
- If a node is drained, resume it on Services. Check both active health and recent breaker transitions.
- If builds run out of memory, stop the full stack and use the base configuration. Tests already limit Vitest concurrency.

## Deployment boundary

This is a local educational deployment. Internet exposure requires TLS, secure cookies, protected observability endpoints, authenticated Redis, secrets management, verified account provisioning, tenancy review, a trusted client-IP boundary and tested backup and failover procedures. Never deploy real customer data to the demonstration services.
