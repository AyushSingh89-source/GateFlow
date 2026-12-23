alter table configuration_versions add column dashboard jsonb not null default '{}'::jsonb;
