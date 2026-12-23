# Reliability

Each process maintains a pool per registered service. The distributed overlay adds a second fixed DNS target per service. No caller can name an arbitrary upstream. Set the following in .env and recreate both gateways with the README command.

```dotenv
POOLS='{"products":{"algorithm":"weighted","weights":[2,1],"interval":2000,"connectMs":1000,"primary":{"threshold":3,"cooldown":5000,"probes":1},"secondary":{"threshold":3,"cooldown":5000,"probes":1}}}'
CACHE_ROUTES='{"/api/v1/products/catalog":30}'
```

Times are milliseconds except cache TTL in seconds. Omitted service options use round_robin and the example timeouts. The proxy retains the overall route deadline including queue and lookup time.

## Selection and failure detection

- round_robin cycles through eligible nodes.
- weighted adds each weight to a running score, chooses the highest and subtracts total weight from its score. Weights 2 and 1 produce A B A over three healthy selections.
- least_connections selects the fewest active requests. Counts measure local in-flight requests, not global socket counts. The starting position rotates to spread idle ties.
- consistent_hash maps the socket peer to a sorted ring of 128 points per node using binary search and scans past unavailable nodes. NAT can collapse clients onto one node. Filtering eligible nodes takes linear work in this implementation.

An active health failure opens a circuit immediately. Passive consecutive transport errors, deadlines and 5xx responses use threshold. Success on ordinary traffic resets the passive counter. Cancelled clients do not count as upstream faults. Each transition advances a generation so late completions cannot close a newer circuit. During OPEN no client traffic reaches that node. After cooldown, HALF_OPEN permits one health probe at a time until the configured number of successes. A failed probe reopens the circuit. No request is automatically replayed. When no node is eligible, callers receive 503. Failures and transitions go to structured process logs. The administrator history view records state transitions across gateways.

## Local failure drill

Use the distributed overlay. Send six GET requests to http://127.0.0.1:8080/api/v1/products and inspect X-Instance. Stop products-b, wait for detection, repeat, then start it and allow recovery.

```sh
docker compose -f compose.yaml -f compose.distributed.yaml --profile distributed stop products-b
docker compose -f compose.yaml -f compose.distributed.yaml --profile distributed start products-b
docker compose logs gateway
```

Observed on the development stack with round robin, six requests split 3/3 before stopping the secondary, 6/0 after four seconds and 3/3 nine seconds after restart. All 18 returned 200. Requests during the detection gap can still fail.

## Public cache

An exact path TTL of zero disables caching. An empty JSON object disables all routes. Only the demo catalog emits eligible public JSON. GET passes quota checks before lookup. Unrecognized headers, including authorization, tenant headers, cookies, API keys and range requests, bypass caching. Keys include service, raw path and query, allowed representation headers, configured TTL and generation. This is a single public demo namespace. Private or tenant-aware routes must stay disabled until explicit tenant partitioning exists.

Only complete 200 application/json responses marked exactly public without Set-Cookie, Vary, ranges or content encoding are captured, up to 64 KiB. Hits replay the JSON body with a fresh gateway request ID. Origin headers are not replayed. A Redis NX lease coalesces short fills across replicas. An ownership check guards publication and unlock. Waiters fall back to origin after a bounded delay, so slow fills can produce additional upstream calls. Invalidation increments a generation and old entries expire automatically. X-Cache and structured logs report hits, misses and bypasses. The local administrative script requires direct Redis access.
