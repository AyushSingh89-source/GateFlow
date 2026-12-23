# GateFlow operations

## Start and verify

The lightweight stack writes history and exports metrics internally. Add the monitoring overlay to run Prometheus and Grafana against both replicas. From the repository root run

```powershell
node scripts/init.mjs
docker compose -f compose.yaml -f compose.distributed.yaml -f compose.monitoring.yaml --profile distributed up --build --wait
pnpm exec tsx scripts/observability.ts
```

The verification script uses the local default ports, generates 12 authorized catalog calls and checks the stored request IDs, changes in both Prometheus counters, Grafana data source health and the queries in all provisioned panels. Run on a quiet stack with the default quota available. After restarting the gateways allow two scrape intervals before comparing counters.

- [Cluster operations](http://127.0.0.1:3001/d/gateflow-cluster) opens Grafana. The initial username is admin. Find GRAFANA_PASSWORD in the ignored local .env. Grafana keeps password changes in its volume.
- [Prometheus targets](http://127.0.0.1:9090/targets) shows the two five-second scrapes. Port 9464 is internal to Docker. Prometheus is unauthenticated and host bindings are loopback-only. Use a trusted local machine.
- [Request logs](http://127.0.0.1:5173/#Request%20logs) shows administrators persisted history. The UI retrieves 50 records at a time. Developers see only the primary gateway's redacted rolling view.

Use the same Compose files and profile with down to stop the stack without deleting persistent volumes.

## Interpreting measurements

Each replica exports completed /api/ requests after response close. Metrics omit health checks, administration and monitoring traffic. Client disconnects use status 499 when no other failure is recorded. Service and upstream labels come from the fixed registry. Unknown or denied routes share an unmatched category. Status codes, cache outcomes and circuit states are finite sets. Raw paths, query strings, request IDs, identities and API keys are never Prometheus labels.

The cluster dashboard sums histogram bucket rates across replicas before estimating percentiles. A percentile from one gateway cannot be averaged with another to obtain the cluster percentile. Grafana uses one-minute rates. Quiet intervals and new series may show no data until there are enough samples.

```promql
histogram_quantile(0.95, sum by (le) (rate(gateflow_request_duration_seconds_bucket[1m])))
sum by (instance) (rate(gateflow_requests_total[1m]))
sum(rate(gateflow_requests_total{code="429"}[1m]))
```

- Request time covers the gateway lifecycle. Upstream time includes dispatch, connection acquisition and response streaming. It can include a slow downstream reader.
- Redis EVAL duration measures successful admission round trips. Full admission time also includes local processing and scheduled leaky-bucket waits.
- Cache hit ratio divides hits by hits plus misses, excluding bypasses. Circuit gauges use 0 for closed, 1 for half-open and 2 for open. Availability additionally excludes drained instances.
- Process memory and runtime samples come from prom-client. PostgreSQL gauges describe the request pool. Redis readiness indicates connection state. Prometheus up indicates scrape success.

## History and retention

Admin-only GET /control/v1/history supports kind=requests or kind=circuits and the before cursor from the previous response's next value. GET /control/v1/analytics?minutes=15 accepts 1–60 minutes. PostgreSQL computes interpolated P50, P95, P99 and mean from retained records and returns the 100 busiest gateway, route and key-ID combinations. The dashboard overview remains a primary-replica sample. Its time filters and nearest-rank percentiles can differ from the database and Prometheus.

Request metadata contains only matched prefixes, correlation IDs, HTTP outcomes, timings and internal references. Key IDs are database UUIDs, never key values. Deleting a route or key clears its reference while preserving historical outcomes. Circuit transitions carry the upstream, previous and next states and failure count. Historical records belong to the local demo organization.

Each replica buffers up to 2,000 events and sends batches of 100 every 250 ms using a separate PostgreSQL pool. Graceful shutdown attempts to drain pending events. Overflow or a failed batch increments gateflow_history_dropped_total. Abrupt process termination can lose buffered events. This best-effort history is unsuitable for billing. Monitor gateflow_history_pending and gateflow_history_dropped_total during bursts.

HISTORY_DAYS defaults to seven. The primary gateway removes up to 1,000 expired rows per table per minute. Cleanup can lag after downtime. Prometheus keeps up to seven days or approximately 512 MB, whichever limit is reached first. The application history and Prometheus retention are independent.

## Local failure exercise

Stopping products-b after both replicas became healthy caused both to leave CLOSED. A scrape captured one in HALF_OPEN and one in OPEN. Both returned to CLOSED after restart. The persistent transition log captured intermediate attempts that fell between scrapes. This checks instrumentation and recovery, not sustained throughput.
