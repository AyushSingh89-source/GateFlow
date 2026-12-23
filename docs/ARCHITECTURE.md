# GateFlow architecture

## Deployment boundaries

```mermaid
flowchart TB
  Browser --> UI[Dashboard Nginx :5173]
  UI -->|control and events| A
  Client --> Ingress[Swagger and Nginx :8082]
  Ingress --> A[Gateway A :8080] & B[Gateway B :8081]
  A & B --> Users[users / users-b] & Orders[orders / orders-b] & Products[products / products-b]
  A & B -->|quotas and public cache| Redis[(Redis)]
  A & B -->|accounts, routes, audits and history| DB[(PostgreSQL)]
  Prometheus -->|9464| A & B
  Grafana --> Prometheus
```

The base file runs one gateway, one instance per demo service, PostgreSQL, Redis and the dashboard. A one-shot migration job initializes PostgreSQL. The distributed overlay and profile add a second gateway and three fixed secondary targets. Optional ingress balances client requests between gateways. Each gateway independently chooses an eligible backend. Optional monitoring scrapes each gateway directly.

## Request lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Gateway
  participant P as PostgreSQL
  participant R as Redis
  participant B as Backend
  C->>G: Method, path, headers and stream
  G->>G: Request ID, path and method validation
  opt Managed alias
    G->>P: Route and JWT membership or API key grant
    P-->>G: Authorized identity
  end
  G->>R: Evaluate all applicable policies
  alt Over quota
    G-->>C: 429 with retry headers
  else Admitted
    opt Eligible public GET
      G->>R: Read response or acquire fill lease
    end
    alt Cache hit
      G-->>C: Cached JSON and fresh correlation ID
    else Forward
      G->>G: Healthy pool, balancing and active count
      G->>B: Stream using keep-alive agent
      B-->>G: Status, headers and body
      G-->>C: Forward with backpressure
      opt Eligible cache fill
        G->>R: Publish if lease is still owned
      end
    end
  end
  G->>G: Update process metrics and release lease
  G--)P: Batch history asynchronously
```

The proxy generates request IDs, strips hop-by-hop headers, drops client credentials before forwarding and routes only to registered service names. Matching accepts a whole ASCII segment. Queries retain their original bytes. A 1 MiB limiter checks known sizes up front and counts streamed chunks. A chunked upload may reach an upstream partially before rejection. Once headers have been sent, transport failures close the stream. No automatic replay occurs.

## State and consistency

| State                                         | Ownership                             | Visible consequence                                                                         |
| --------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------- |
| Protected routes, grants and sessions         | PostgreSQL read during authentication | New lookups see committed changes. In-flight work can finish.                               |
| Balancing, draining, quotas and TTL overrides | Versioned PostgreSQL settings         | Replicas poll every two seconds. During convergence different versions can briefly coexist. |
| Admission and eligible cache entries          | One Redis primary                     | All replicas share counters. Redis unavailability follows the chosen failure mode.          |
| Breakers and load counters                    | Local process                         | One replica can prefer or exclude an instance before the other does.                        |
| Request history and transitions               | Bounded local writer to PostgreSQL    | Recent entries can arrive late or be lost during a crash.                                   |
| Metrics                                       | Process registry and Prometheus       | Histogram buckets aggregate across replicas.                                                |

The [ER diagram](ER.md) covers the relational design. Some normalized tables reserve future policy-management features. Current runtime overrides use configuration_versions.dashboard. The dashboard reads one gateway's recent activity and uses the admin history API for cluster-wide summaries.

## Failure contract

Malformed paths return 400, absent credentials 401, denied permissions 403, unknown routes 404, unsupported demo methods 405 and oversized bodies 413. Quota rejection returns 429. Upstream transport failures return 502, unavailable dependencies or exhausted pools 503, and upstream deadlines 504 when the response is still uncommitted.

The optional ingress enforces its own 1 MiB body cap and does not retry failed requests. The gateway trusts the socket peer only. Clients behind the same ingress may therefore share IP-based quotas and consistent-hash affinity.
