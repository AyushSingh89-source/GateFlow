# Interview preparation

## One-minute project explanation

I built GateFlow to answer a specific question. How can two gateway instances enforce one client quota even when requests arrive together? My TypeScript gateway authenticates a caller, resolves the applicable policies and asks Redis to decide them in one Lua execution. It then checks a public cache and selects a healthy backend. PostgreSQL stores route definitions, identity data and historical activity. I verified the result through separate gateway processes, Redis integration tests and k6. In the shared quota experiment each of three algorithms admitted seven calls and rejected thirty-three. The system still depends on a single Redis primary.

Use that explanation only after you can trace the implementation yourself. Be candid about tools and assistance used during development.

## Questions worth rehearsing

**1. Why can two perfectly correct local limiters violate a quota?** Each process can grant its own full allowance. The shared admission script sees the same state for both processes.

**2. Why use a Lua script instead of incrementing each counter separately?** Atomic increments protect individual counters. They do not prevent charging the organization after a user-specific rule rejects a request. GateFlow evaluates all applicable rules before the write loop. Runtime errors during writes do not provide database-style rollback.

**3. Why EVALSHA?** Repeated calls transmit the script identifier instead of the complete Lua body. NOSCRIPT means the server has no matching script and the caller can load it by executing EVAL. After a network timeout the first command may already have consumed quota. Retrying would risk double charging.

**4. Why does a sliding log require more memory?** It retains the timestamp of each accepted request in the window. A fixed counter stores only an interval and count. A rolling log avoids the reset-boundary burst at the cost of storage and cleanup.

**5. Why bound a leaky bucket's waiting time?** Pending requests retain sockets and local state. An overloaded backend can turn an unbounded queue into a memory problem. Reservations expire and cancellation can waste a scheduled slot.

**6. What does the load-balancer experiment teach?** The first least-connections implementation favored the first node on ties, sending 193 of 240 calls there. Rotating the starting position produced 120/120 in the next run. A deterministic idle-arrival regression test verifies the tie case. Arbitrary workloads need not split evenly.

**7. Why did the hash ring select the same backend 240 times?** The affinity key was a single client IP. That is expected for a deterministic ring. Test many independently authorized client identities before drawing conclusions about key distribution.

**8. Why might the warm cache be slower?** The origin creates a tiny JSON response in memory. The cache path adds Redis round trips and serialization. It avoided 240 backend calls but delivered fewer requests per second than the corresponding uncached case. An expensive read workload could behave differently.

**9. What happens after an instance fails?** An active health failure or the passive threshold opens the circuit. Recovery probes run after cooldown. A generation number prevents late completions from an older circuit state from overriding a newer decision.

**10. What if a POST times out after the service saved the order?** The client cannot infer whether the write committed. GateFlow avoids automatic replay. A real order service would enforce an idempotency key in the same transaction as the order write.

**11. Why use JWTs if session state is still checked?** Signed claims authenticate the token. Database membership and refresh-family checks support role changes and logout before access-token expiry. The trade-off is a database lookup on protected traffic.

**12. How do you keep observability affordable?** Use a finite set of service labels and status codes. Keep request IDs and key IDs out of Prometheus. Use bounded history batches with explicit drop counters and separate data access permissions.

**13. Why not average two P95 values?** Each percentile hides its sample size and distribution. Sum histogram bucket rates across replicas before estimating a quantile. For persisted request rows use an ordered-set aggregate.

**14. What would you change for multiple regions?** Begin with consistency requirements. A central primary can enforce a strict quota with additional latency. Regional allocations bound overshoot or strand capacity. Splitting the current script across cluster slots requires redesigning policy placement.

**15. What performance claim can you defend?** One 240-call, four-user local token-bucket run completed about 399 requests/s at 8.23 ms P95. The load included pacing, shared hardware and a small synthetic service. The data does not establish a production traffic ceiling.

## Five-minute demonstration

1. Show the topology and send requests through the local Swagger ingress. Explain why backend balancing is separate from gateway selection.
2. Compare fixed and sliding windows with the deterministic boundary test in tests/limits.test.ts. Show token refill and paced release in Playground.
3. Register a protected route in the console, issue a scoped key and call it. Revoke the key and show the next access is denied. Avoid projecting key material.
4. Drain a secondary instance, observe traffic moving and resume it. Distinguish operator draining from a failed health probe.
5. Show cluster request history and the measured cache and quota results. End with the single Redis dependency and one concrete improvement.

## Evidence-based résumé drafts

- Implemented four rate-limiting algorithms and atomic Redis Lua admission across two Node.js gateway replicas. Verified a shared seven-request quota under 40 local calls per policy.
- Built a streaming HTTP proxy with four balancing strategies, per-instance circuit breakers and a Redis cache. Validated backend exclusion and recovery using local k6 workloads.
- Instrumented latency histograms, structured history and a 14-panel Grafana dashboard. Tested browser administration workflows with Playwright.

Select two points relevant to the position. Avoid unsupported speedup percentages and production-scale claims.
