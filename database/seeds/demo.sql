insert into organizations(name,slug) values ('Local demo','local-demo') on conflict do nothing;
insert into configuration_versions(organization_id) select id from organizations where slug='local-demo' on conflict do nothing;
insert into backend_services(organization_id,name) select id,service from organizations cross join unnest(array['users','products','orders']) service where slug='local-demo' on conflict do nothing;
insert into service_instances(organization_id,service_id,authorized_target,port)
select s.organization_id,s.id,s.name||suffix,case s.name when 'users' then 4001 when 'orders' then 4002 else 4003 end
from backend_services s join organizations o on s.organization_id=o.id cross join unnest(array['','-b']) suffix
where o.slug='local-demo' and s.name in ('users','orders','products') on conflict do nothing;
