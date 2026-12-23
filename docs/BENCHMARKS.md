# GateFlow local measurements

Run started 2026-12-23T15:28:02.546Z and finished 2026-12-23T15:29:26.733Z. See [raw k6 summaries](benchmark-results.json) and the [initial run](benchmark-initial.json).

## Environment and method

11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz, 8 logical CPUs, 7.70 GiB RAM. Windows 10.0.26300. Docker Engine 29.10.2 with 3.68 GiB available. Other local containers remained running.

The runner creates an isolated Compose project on internal networks, with temporary PostgreSQL and Redis storage. Both gateway processes stay running. Single sends to one, dual alternates requests between them. k6 1.3.0 runs inside Docker, with redirects and usage reporting disabled. It calls the local product catalog. Each throughput case executes 240 shared iterations, one GET per iteration, a 5 ms pause after each call and a 30 s cap. The cache case primes once before measurement. The other cases disable caching. The admission ceiling is 100,000 per minute, bucket capacity 100,000. Round robin and token bucket apply unless varied. No monitoring UI or Prometheus is required.

## Observed results

RPS is completed iterations per elapsed second, including pacing. Percentiles are HTTP durations in milliseconds without pacing. A / B counts backend selections. Cache hits skip both backends. Each case had 240 accepted responses and zero unexpected responses.

| Case                | VUs |    RPS |  P50 |   P95 |   P99 |     A / B | Hits |
| ------------------- | --: | -----: | ---: | ----: | ----: | --------: | ---: |
| Direct product      |   1 | 156.88 | 0.71 |  1.01 |  1.28 |   240 / 0 |    0 |
| Direct product      |   4 | 608.76 | 0.76 |  1.36 |  1.83 |   240 / 0 |    0 |
| Single gateway      |   1 | 116.92 | 2.71 |  4.06 |  4.93 | 120 / 120 |    0 |
| Round robin / token |   4 | 399.45 | 3.51 |  8.23 | 18.71 | 120 / 120 |    0 |
| Two gateways        |   4 | 359.22 | 3.50 | 13.36 | 18.25 | 120 / 120 |    0 |
| Warm catalog cache  |   4 | 375.49 | 4.00 |  9.58 | 13.65 |     0 / 0 |  240 |
| Fixed window        |   4 | 413.09 | 3.10 |  8.55 | 14.02 | 120 / 120 |    0 |
| Sliding log         |   4 | 458.63 | 2.47 |  5.83 |  9.26 | 120 / 120 |    0 |
| Leaky bucket        |   4 | 403.47 | 3.46 |  8.43 | 11.28 | 120 / 120 |    0 |
| Weighted 2 to 1     |   4 | 498.19 | 2.06 |  3.52 |  6.04 |  160 / 80 |    0 |
| Least connections   |   4 | 491.57 | 2.14 |  4.29 |  6.91 | 120 / 120 |    0 |
| Consistent hash     |   4 | 476.31 | 2.31 |  4.72 |  6.77 |   0 / 240 |    0 |
| Secondary offline   |   4 | 466.04 | 2.42 |  4.99 |  7.22 |   240 / 0 |    0 |
| After recovery      |   4 | 451.99 | 2.45 |  6.35 | 12.54 | 120 / 120 |    0 |

## Quota and recovery checks

Each strict policy received 40 unpaced requests across two gateways from four virtual users. A fresh limit of seven used a 24-hour interval and capacity seven. fixed admitted 7 and returned 33 HTTP 429s. sliding admitted 7 and returned 33 HTTP 429s. token admitted 7 and returned 33 HTTP 429s.

From completion of the Docker stop command, the next observed OPEN state took 1696 ms. After start, the next observed CLOSED state took 5748 ms. These are polling observations including docker exec overhead. Traffic was measured after detection and recovery. No claim is made about requests during those gaps.

## Admission costs and interpretation

Redis script round trips before the failure drill, from per-process histogram sums and counts. gateway averaged 0.90 ms over 2281 successful calls. replica averaged 1.49 ms over 120 successful calls. These span multiple configurations and include initial script loading.

The first trial exposed a least-connections tie bias. The original implementation selected the first idle instance every time. The revised implementation rotates ties. Consistent hashing intentionally concentrates this single source IP on one backend. The initial run used an ignored top-level duration option while still enforcing its iteration count. The final run sets the cap on the shared-iterations scenario.

These are short, single-pass functional measurements on a shared laptop. Scheduling, connection establishment, startup and run order can dominate differences. The direct echo-like service does little work. A Redis lookup can cost more than this origin. A second gateway shares the same CPU, Redis and database, so these results do not establish horizontal scaling, a maximum throughput or an SLA.

## Reproduce

From the project root with Docker running, run node scripts/benchmark.mjs then node scripts/report.mjs. The runner uses a random project name and fresh secrets, never accepts a target URL, and removes its test stack on exit. The commands replace the latest local measurement files. Keep a copy before repeating if comparing runs.
