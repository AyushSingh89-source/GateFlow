import type { Pool } from "pg";
export type Outcome = {
  id: string;
  route?: string;
  method: string;
  status: number;
  ms: number;
  instance?: string;
  cache?: string;
  upstreamMs?: number;
  keyId?: string;
  routeId?: string;
};
export type Transition = {
  instance: string;
  from: string;
  to: string;
  failures: number;
};
type Item = (Outcome | Transition) & { time: number };
const write = `with batch as (
select x.*,o.id org,i.id backend from jsonb_to_recordset($1::jsonb)
as x(id uuid,route text,method text,status integer,ms float,instance text,cache text,"upstreamMs" float,"keyId" uuid,"routeId" uuid,"from" text,"to" text,failures int,time bigint)
join organizations o on o.slug='local-demo'
left join service_instances i on i.authorized_target=x.instance and i.organization_id=o.id
), transitions as (
insert into circuit_breaker_events(organization_id,instance_id,gateway_id,previous_state,new_state,reason,created_at)
select org,backend,$2,"from","to",'failures='||failures,to_timestamp(time/1000.0) from batch where "to" is not null and backend is not null
)
insert into request_logs(organization_id,request_id,gateway_id,method,route_prefix,status_code,latency_ms,cache_result,instance_id,upstream_ms,api_key_id,route_id,created_at)
select x.org,x.id,$2,x.method,x.route,x.status,x.ms,x.cache,x.backend,x."upstreamMs",k.id,r.id,to_timestamp(x.time/1000.0)
from batch x left join api_keys k on k.id=x."keyId" and k.organization_id=x.org
left join api_routes r on r.id=x."routeId" and r.organization_id=x.org
where x.status is not null on conflict(request_id) do nothing`;
export async function prune(db: Pool, days: number) {
  for (const table of ["request_logs", "circuit_breaker_events"]) {
    await db.query(
      `delete from ${table} where id in (select id from ${table} where created_at<now()-$1::int*interval '1 day' order by created_at limit 1000)`,
      [days],
    );
  }
}
export function history(
  db: Pool,
  gateway: string,
  days: number,
  drop: (n: number) => void,
) {
  const pending: Item[] = [];
  let active: Promise<void> | undefined;
  function flush() {
    if (!active && pending.length) {
      const batch = pending.splice(0, 100);
      active = db
        .query(write, [JSON.stringify(batch), gateway])
        .then(() => {})
        .catch(() => {
          drop(batch.length);
          console.error(
            JSON.stringify({
              event: "history_write_failed",
              count: batch.length,
            }),
          );
        })
        .finally(() => (active = undefined));
    }
    return active;
  }
  const timer = setInterval(flush, 250);
  const cleanup =
    gateway === "gateway"
      ? setInterval(
          () =>
            void prune(db, days).catch(() =>
              console.error("History cleanup unavailable"),
            ),
          60000,
        )
      : undefined;
  return {
    push(event: Outcome | Transition) {
      if (pending.length >= 2000) {
        drop(1);
        return;
      }
      pending.push({ ...event, time: Date.now() });
    },
    depth: () => pending.length,
    async close() {
      clearInterval(timer);
      clearInterval(cleanup);
      while (active || pending.length) await flush();
    },
  };
}
