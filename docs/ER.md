# Relational schema

```mermaid
erDiagram
 organizations ||--o{ organization_members : owns
 users ||--o{ organization_members : user_id
 organizations ||--o{ api_keys : owns
 organization_members ||--o{ api_keys : ownership
 users ||--o{ api_keys : user_id
 organizations ||--o{ backend_services : owns
 organizations ||--o{ service_instances : owns
 backend_services ||--o{ service_instances : service_id
 organizations ||--o{ api_routes : owns
 backend_services ||--o{ api_routes : service_id
 organizations ||--o{ api_key_routes : owns
 api_keys ||--o{ api_key_routes : api_key_id
 api_routes ||--o{ api_key_routes : route_id
 organizations ||--o{ rate_limit_policies : owns
 organizations ||--o{ route_rate_limit_policies : owns
 api_routes ||--o{ route_rate_limit_policies : route_id
 rate_limit_policies ||--o{ route_rate_limit_policies : policy_id
 organizations ||--o{ policy_overrides : owns
 rate_limit_policies ||--o{ policy_overrides : policy_id
 organizations ||--o{ load_balancing_configs : owns
 backend_services ||--o| load_balancing_configs : service_id
 organizations ||--o{ circuit_breaker_configs : owns
 service_instances ||--o| circuit_breaker_configs : instance_id
 organizations ||--o{ cache_policies : owns
 api_routes ||--o| cache_policies : route_id
 organizations ||--o{ request_logs : owns
 api_routes |o--o{ request_logs : route_id
 api_keys |o--o{ request_logs : api_key_id
 service_instances |o--o{ request_logs : instance_id
 organizations ||--o{ audit_logs : owns
 users |o--o{ audit_logs : actor_id
 users ||--o{ refresh_tokens : user_id
 organizations ||--o| configuration_versions : owns
 organizations ||--o{ circuit_breaker_events : owns
 service_instances ||--o{ circuit_breaker_events : instance_id
```

Single configuration rows are constrained by primary key in the [schema](../database/migrations/001.sql).

The 19 application tables are accompanied by schema_migrations. Apply all [migrations](../database/migrations) in order. Later files add key usage tracking, dashboard overrides, per-gateway activity fields and nullable history references.
