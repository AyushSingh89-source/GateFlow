create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null, slug text unique not null,
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text unique not null check(email=lower(trim(email)) and email<>''), password_hash text not null, enabled boolean not null default true,
  created_at timestamptz not null default now()
);

create table organization_members (
  organization_id uuid not null references organizations(id),
  role text not null check(role in ('admin','developer')), primary key(organization_id,user_id),
  created_at timestamptz not null default now(),
  user_id uuid not null,foreign key(user_id) references users(id)
);

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  prefix text not null,key_hash text unique not null,expires_at timestamptz check(expires_at>created_at), revoked_at timestamptz,last_used_at timestamptz,foreign key(organization_id,user_id) references organization_members(organization_id,user_id),
  created_at timestamptz not null default now(),
  user_id uuid not null,foreign key(user_id) references users(id)
);

create table backend_services (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  name text not null,unique(organization_id,name),health_path text default '/health' not null,health_interval_ms int not null default 5000 check(health_interval_ms>0),
  created_at timestamptz not null default now()
);

create table service_instances (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  authorized_target text not null check(authorized_target ~ '^[a-z0-9-]+$'),port int not null check(port between 1 and 65535),weight int not null default 1 check(weight>0),enabled boolean not null default true,unique(service_id,authorized_target,port),
  created_at timestamptz not null default now(),
  service_id uuid not null,foreign key(organization_id,service_id) references backend_services(organization_id,id)
);

create table api_routes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  path_pattern text not null check(left(path_pattern,1)='/'),method text not null check(method in ('GET','POST','PUT','PATCH','DELETE','OPTIONS','HEAD')),auth_mode text not null default 'either' check(auth_mode in ('either','jwt','key','public')),timeout_ms int not null default 5000 check(timeout_ms between 1 and 120000),enabled boolean not null default true,unique(organization_id,method,path_pattern),
  created_at timestamptz not null default now(),
  service_id uuid not null,foreign key(organization_id,service_id) references backend_services(organization_id,id)
);

create table api_key_routes (
  organization_id uuid not null references organizations(id),
  primary key(api_key_id,route_id),
  created_at timestamptz not null default now(),
  api_key_id uuid not null,foreign key(organization_id,api_key_id) references api_keys(organization_id,id),
  route_id uuid not null,foreign key(organization_id,route_id) references api_routes(organization_id,id)
);

create table rate_limit_policies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  scope text not null check(scope in ('global','organization','endpoint','ip','user','key')),algorithm text not null check(algorithm in ('fixed','sliding','token','leaky')),quota int not null check(quota>0),window_ms int not null check(window_ms>0),capacity int check(capacity>0),priority int not null default 0,failure_mode text not null default 'closed' check(failure_mode in ('open','closed')),
  created_at timestamptz not null default now()
);

create table route_rate_limit_policies (
  organization_id uuid not null references organizations(id),
  primary key(route_id,policy_id),
  created_at timestamptz not null default now(),
  route_id uuid not null,foreign key(organization_id,route_id) references api_routes(organization_id,id),
  policy_id uuid not null,foreign key(organization_id,policy_id) references rate_limit_policies(organization_id,id)
);

create table policy_overrides (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  subject text not null,configuration jsonb not null,starts_at timestamptz not null,expires_at timestamptz not null check(expires_at>starts_at),
  created_at timestamptz not null default now(),
  policy_id uuid not null,foreign key(organization_id,policy_id) references rate_limit_policies(organization_id,id)
);

create table load_balancing_configs (
  organization_id uuid not null references organizations(id),
  algorithm text not null check(algorithm in ('round_robin','weighted','least_connections','consistent_hash')),primary key(service_id),
  created_at timestamptz not null default now(),
  service_id uuid not null,foreign key(organization_id,service_id) references backend_services(organization_id,id)
);

create table circuit_breaker_configs (
  organization_id uuid not null references organizations(id),
  primary key(instance_id),failure_threshold int not null check(failure_threshold>0),recovery_timeout_ms int not null check(recovery_timeout_ms>0),probe_limit int not null check(probe_limit>0),
  created_at timestamptz not null default now(),
  instance_id uuid not null,foreign key(organization_id,instance_id) references service_instances(organization_id,id)
);

create table cache_policies (
  organization_id uuid not null references organizations(id),
  primary key(route_id),enabled boolean not null default false,ttl_seconds int not null check(ttl_seconds>0),vary_headers text[] not null default '{}',
  created_at timestamptz not null default now(),
  route_id uuid not null,foreign key(organization_id,route_id) references api_routes(organization_id,id)
);

create table request_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  request_id uuid unique not null,status_code int not null check(status_code between 100 and 599),latency_ms double precision not null check(latency_ms>=0),
  created_at timestamptz not null default now(),
  route_id uuid ,foreign key(organization_id,route_id) references api_routes(organization_id,id),
  api_key_id uuid ,foreign key(organization_id,api_key_id) references api_keys(organization_id,id),
  instance_id uuid ,foreign key(organization_id,instance_id) references service_instances(organization_id,id)
);

create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  action text not null,resource_id uuid,changes jsonb,
  created_at timestamptz not null default now(),
  actor_id uuid ,foreign key(actor_id) references users(id)
);

create table refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text unique not null,family_id uuid not null,expires_at timestamptz not null check(expires_at>created_at),revoked_at timestamptz,
  created_at timestamptz not null default now(),
  user_id uuid not null,foreign key(user_id) references users(id)
);

create table configuration_versions (
  organization_id uuid not null references organizations(id),
  primary key(organization_id),version bigint not null default 1 check(version>0),updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table circuit_breaker_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  unique(organization_id,id),
  gateway_id text not null,previous_state text not null,new_state text not null,reason text not null,
  created_at timestamptz not null default now(),
  instance_id uuid not null,foreign key(organization_id,instance_id) references service_instances(organization_id,id)
);

create index on request_logs(organization_id,created_at desc,id);
create index on request_logs(route_id,created_at);
create index on request_logs(api_key_id,created_at);
create index on request_logs(created_at);
create index on audit_logs(organization_id,created_at desc,id);
create index on refresh_tokens(expires_at);
create index on circuit_breaker_events(instance_id,created_at);
