alter table api_keys add column usage_count bigint not null default 0;
create index refresh_family on refresh_tokens(family_id);
create index member_user on organization_members(user_id);
create index keys_owner on api_keys(organization_id,user_id);
