# Shared admission

The TypeScript reference algorithms still power isolated tests. Compose uses admit.lua via EVALSHA on one Redis primary, falling back to EVAL only on NOSCRIPT. A gateway hashes each policy scope and subject with algorithm, window and capacity to build expiring keys. SHA-256 here avoids storing raw IDs in keys. It is not anonymization.

## Decision protocol

1. Resolve subjects. Global covers all calls, service spans methods, endpoint combines HTTP method and registered prefix, and IP uses the socket peer. Docker NAT can merge peers. The engine accepts trusted organization, user and key IDs. The authenticated route resolver supplies these values for managed aliases. The gateway applies identity scopes only for verified identities. It requires a non-identity rule for public traffic. In strict library mode, a missing required subject fails closed.
2. Read Redis TIME once and clamp to the last admitted timestamp per key. Each scope appears once. For fixed and sliding rules an optional override object with start and endMs (epoch milliseconds, inclusive start, exclusive end) and quota replaces only that rule's quota. Counters survive expiry of the override.
3. Evaluate every rule without writes. All must allow. A denial returns the longest retry delay. On acceptance the smallest remaining count selects the displayed policy. Configuration order breaks ties.
4. Commit planned updates with expiry in the same Lua execution. Redis serializes script execution. A normal quota denial cannot consume other allowances. Redis does not roll back runtime errors after writes.

## Storage and timing

Fixed counters expire on aligned boundaries. Sliding logs store unique request IDs at millisecond scores. ZCOUNT and ZRANGE evaluate live entries before expired scores are pruned at commit. Cost is O(log n + expired entries) with O(n) storage. Token credits expire after enough idle time for full refill. The other algorithms use constant Redis state per subject.

One leaky policy can reserve a release timestamp per call. The originating gateway holds the socket and waits locally. The next timestamp expires when all reserved work should have started. Cancellation, network delay, timeout or a crashed worker can waste a slot. Reservations control planned starts. Event-loop stalls and network jitter can shift actual dispatch times. No bodies enter Redis.

## Operational limits

The Redis wait is capped at 500 ms or the remaining route budget. No automatic admission retry is issued after an ambiguous timeout. Redis might already have charged that request. A closed gateway returns 503 on dependency failure. Open mode can exceed quotas. Health probes currently describe the process only. Persistence does not guarantee lossless failover. Multiple hash slots, replicas of Redis, and cluster failover are outside this phase.

The integration suite starts two HTTP listeners with independent clients against real Redis. A separate local Compose smoke run split 40 simultaneous requests between ports 8080 and 8081 with a fresh seven-request sliding quota. Seven returned 200 and 33 returned 429. This verifies quota enforcement for that run, not throughput.
