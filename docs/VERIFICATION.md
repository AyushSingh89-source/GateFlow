# Verification record

## Local checks

The final Phase 9 pass used two gateway listeners, six demo services, PostgreSQL, Redis, the React dashboard, Prometheus and Grafana. The ingress was added and verified separately during delivery.

| Check                           | Observed result                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| pnpm check                      | Strict TypeScript, ESLint and formatting passed                                                         |
| pnpm test with TEST_REPLICA=yes | 65 tests passed in 9 files                                                                              |
| pnpm e2e                        | Chromium workflow passed, including desktop and mobile                                                  |
| scripts/observability.ts        | Six additional catalog requests per replica. All 12 IDs found in storage. All 14 Grafana panels queried |
| scripts/verify-ingress.mjs      | 28 Swagger operations rendered, 8 routed calls split 4/4, anonymous account lookup returned 401         |
| scripts/benchmark.mjs           | 17 completed cases, including three independent quota checks                                            |

GitHub Actions is configured. This record covers local execution only.

## Coverage

- Foundation verifies configuration, real Redis expiration, migrations, seed integrity and tenant constraints.
- Proxy tests cover streaming, connection reuse, deadlines, cancellation, header filtering, body limits and registered destinations.
- Reference and distributed tests cover quota boundaries, concurrent admission, queue cleanup, policy intersection, expiry and unavailable Redis clients.
- Reliability tests cover rotation, weights, least-connection ties, affinity, failed recovery, stale completions, no POST replay and cache isolation.
- Control, security and history tests cover credential storage, denied operations, role enforcement, key lifecycle, session replay, cross-site rejection, public metric isolation, bounded cleanup and persistence.
- Chromium exercises role-aware navigation, route creation, key issuance, logs, simulation, mobile layout and logout.

## Interpretation

Functional checks include both controlled fixtures and real Docker processes. Local tests do not constitute an independent security audit. Benchmarks use a dedicated Compose project with no published ports and test only the known local product service. They do not exercise a WAN, TLS termination, replicated databases, long-duration saturation or disaster recovery.

The initial k6 run warned that a top-level duration setting was ignored. Its iteration bound remained active. The final runner uses an explicit shared-iterations scenario with a 30-second cap. The initial and final JSON files preserve both measurements. The least-connections regression test exercises idle arrivals directly. Several settings changed between measurement runs, so any observed timing difference cannot be attributed exclusively to Lua script caching.
