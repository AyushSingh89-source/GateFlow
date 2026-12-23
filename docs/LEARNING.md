# Foundation

A foreign key verifies that a referenced row exists. A route referencing only a service ID could point to another organization's service. Referencing the pair (organization_id, service_id) requires both values to match the same row.

A transaction makes schema changes and migration history commit together. An advisory lock serializes concurrent migration runners. A digest detects edits to a previously applied migration. For example, adding an index after deployment requires a new file so existing and fresh databases converge.

The integrity test uses a savepoint before each expected failure. PostgreSQL requires rolling back to that savepoint before the next query. The outer rollback removes temporary records.

## Trace one request

Start at apps/gateway/proxy.ts. Follow a GET for /api/v1/products/catalog through method matching, admission, cache lookup and instance selection. Repeat it before the cache TTL expires. The second request still needs admission. Otherwise, a client could avoid a quota by repeatedly requesting cached content.

**Exercise.** Compare X-Cache, X-Request-ID and X-Instance on the two calls. A hit should have a fresh request ID. No backend instance was selected for that hit.

## Streaming and backpressure

A stream makes chunks available as the network delivers them. If an upstream writes faster than a client can receive, buffering without a bound increases memory use. Node's pipe mechanism pauses a readable stream when its destination cannot take more data. The size-checking Transform counts bytes as they pass. This saves memory but cannot undo data already sent to an upstream.

**Exercise.** Read the test that receives a response before the upload ends. Explain why eagerly parsing every request as JSON would break this use case.

## Admission and clocks

The [reference algorithms](ALGORITHMS.md) accept a controllable clock so time boundaries can be tested without waiting. Redis uses its own TIME for shared decisions. For a rate of three tokens per second, 333 milliseconds yields 999 credit units. One token costs 1,000 units. The next millisecond makes a request possible. Keeping the remainder prevents slow accumulation of rounding errors.

In packages/rate-limiter/admit.lua, follow two rules. Imagine a user quota of one and a global quota of two. Accept the first request from A and deny the second. User B still has access to the second global slot. The script computes all plans before writing any quota changes.

**Exercise.** Identify why attempting a second EVAL after an ambiguous timeout could consume the final slot twice. Compare this with a definite NOSCRIPT reply.

## Balancing and resilience

With weights 2 and 1, smooth weighted rotation adds each weight to its node's score, selects the highest and subtracts three from the winner. Starting at zero, the resulting winners are A, B and A. Least connections instead looks at the number of requests still in flight. With slow clients, even that number is only a local estimate of backend work.

Suppose one request is slow while two fail and open the circuit. The old request later succeeds. A generation counter lets the system recognize that it started before the latest state transition. Its completion releases resources without overriding the newer OPEN decision.

**Exercise.** Compare a manual drain with a network failure. Both exclude a node from selection. A drain stays in effect until an operator changes it. Recovery probes can end an outage automatically.

## Cache consistency

A cache miss can produce many identical origin requests. A short Redis lease gives one request a chance to fill the entry. The owner checks its unique lease token before publishing, since another owner might have acquired the lock after expiration. Waiters have a deadline to avoid indefinitely waiting on a dead owner.

Generation-based invalidation changes the namespace for subsequent lookups. Older values can finish expiring naturally without a full key scan. Compare this with deleting one query variant by hand.

## Sessions and identity

A signed access token answers who issued a claim and whether it was modified. Authorization must still determine what the caller is allowed to do. GateFlow checks current membership, enabled status and refresh family. Key authentication checks its digest, expiration, revocation and matching route grant. Read the [threat model](SECURITY.md) before using the public demo aliases.

**Exercise.** Rotate a key using a temporary test account. Explain why revoking the old key and inserting the new one in a single transaction prevents gaps when an operation fails.

## Observability and measurement

Counters record cumulative events. Gauges represent current state. Histograms count observations in buckets. The [monitoring guide](OBSERVABILITY.md) walks through aggregation. A rate computed over a minute, a P95 across stored rows and a percentile from a short k6 run each describe a different population.

A closed-loop k6 user waits for a response before sending the next request. With four users and five milliseconds of pacing, even a zero-cost origin would allow about 800 calls per second before overhead. As latency rises, offered traffic falls. The [benchmark](BENCHMARKS.md) therefore compares specific workloads. To estimate sustained capacity, a separate experiment would hold arrival rate constant, monitor dropped iterations and run multiple trials on dedicated hardware.

**Exercise.** Use the raw JSON to compute cache hit percentage, compare the gateway P99 with the origin P99, and identify what extra data would be needed to separate Redis time from CPU and scheduling time.
