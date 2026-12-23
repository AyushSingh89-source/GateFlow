alter table request_logs
 add column gateway_id text,
 add column route_prefix text,
 add column method text,
 add column cache_result text,
 add column upstream_ms double precision,
 drop constraint request_logs_organization_id_route_id_fkey,
 drop constraint request_logs_organization_id_api_key_id_fkey,
 add foreign key (organization_id,route_id) references api_routes(organization_id,id) on delete set null (route_id),
 add foreign key (organization_id,api_key_id) references api_keys(organization_id,id) on delete set null (api_key_id);
create index breaker_history_idx on circuit_breaker_events(organization_id,created_at desc,id desc);
create index log_cursor_idx on request_logs(organization_id,created_at desc,id desc);
