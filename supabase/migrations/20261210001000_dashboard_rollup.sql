create table private.completion_daily(
 day_key date primary key, pieces bigint not null, meters numeric not null, expected numeric not null,
 second_pieces bigint not null, second_meters numeric not null, net_seconds numeric not null
);
alter table private.completion_daily enable row level security;
lock table public.inspections in share row exclusive mode;
insert into private.completion_daily
select (i.finished_at at time zone 'America/Sao_Paulo')::date,count(*),sum(i.actual_meters),sum(i.expected_meters),
 count(*) filter(where i.is_second_quality),sum(case when i.is_second_quality then i.actual_meters else 0 end),
 coalesce(sum(s.wall_seconds),0)
from public.inspections i
left join lateral (select sum(extract(epoch from ended_at-started_at)) wall_seconds
 from public.inspection_segments where inspection_id=i.id) s on true
where i.status='completed' and i.is_current_result and i.deleted_at is null
group by 1;

create function private.refresh_completion_daily() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  insert into private.completion_daily as daily
  select (i.finished_at at time zone 'America/Sao_Paulo')::date,count(*),sum(i.actual_meters),sum(i.expected_meters),
   count(*) filter(where i.is_second_quality),sum(case when i.is_second_quality then i.actual_meters else 0 end),coalesce(sum(s.wall_seconds),0)
  from new_rows i
  left join lateral (select sum(extract(epoch from ended_at-started_at)) wall_seconds
   from public.inspection_segments where inspection_id=i.id) s on true
  where i.status='completed' and i.is_current_result and i.deleted_at is null group by 1 order by 1
  on conflict(day_key) do update set pieces=daily.pieces+excluded.pieces,meters=daily.meters+excluded.meters,
   expected=daily.expected+excluded.expected,second_pieces=daily.second_pieces+excluded.second_pieces,
   second_meters=daily.second_meters+excluded.second_meters,net_seconds=daily.net_seconds+excluded.net_seconds;
 else
  with changes as (
   select n.id,n.finished_at,n.actual_meters,n.expected_meters,n.is_second_quality,1 direction
   from new_rows n where n.status='completed' and n.is_current_result and n.deleted_at is null
   union all
   select o.id,o.finished_at,o.actual_meters,o.expected_meters,o.is_second_quality,-1
   from old_rows o where o.status='completed' and o.is_current_result and o.deleted_at is null
  )
  insert into private.completion_daily as daily
  select (i.finished_at at time zone 'America/Sao_Paulo')::date,sum(i.direction),sum(i.direction*i.actual_meters),sum(i.direction*i.expected_meters),
   coalesce(sum(i.direction) filter(where i.is_second_quality),0),sum(case when i.is_second_quality then i.direction*i.actual_meters else 0 end),
   coalesce(sum(i.direction*s.wall_seconds),0)
  from changes i
  left join lateral (select sum(extract(epoch from ended_at-started_at)) wall_seconds
   from public.inspection_segments where inspection_id=i.id) s on true
  group by 1 order by 1
  on conflict(day_key) do update set pieces=daily.pieces+excluded.pieces,meters=daily.meters+excluded.meters,
   expected=daily.expected+excluded.expected,second_pieces=daily.second_pieces+excluded.second_pieces,
   second_meters=daily.second_meters+excluded.second_meters,net_seconds=daily.net_seconds+excluded.net_seconds;
 end if;
 return null;
end $$;
revoke all on function private.refresh_completion_daily() from public,anon,authenticated;
create trigger rollup_inspection_create after insert on public.inspections referencing new table as new_rows
for each statement execute function private.refresh_completion_daily();
create trigger rollup_inspection_change after update on public.inspections referencing old table as old_rows new table as new_rows
for each statement execute function private.refresh_completion_daily();

create or replace function public.dashboard_summary(first_day date,last_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); a timestamptz:=first_day::timestamp at time zone 'America/Sao_Paulo';
 b timestamptz:=(last_day+1)::timestamp at time zone 'America/Sao_Paulo'; out_data jsonb;
begin
 if a is null or b is null or first_day>last_day or last_day-first_day>366 then raise exception 'VALIDATION: intervalo inválido'; end if;
 with daily as (
  select day_key,pieces,meters,expected,second_pieces,second_meters,net_seconds
  from private.completion_daily where day_key between first_day and last_day and pieces>0
 ), totals as (
  select coalesce(sum(pieces),0) pieces,coalesce(sum(meters),0) meters,coalesce(sum(expected),0) expected,
  coalesce(sum(second_pieces),0) second_pieces,coalesce(sum(second_meters),0) second_meters,coalesce(sum(net_seconds),0) seconds from daily
 ), pause_groups as (
  select p.reason_snapshot reason,sum(extract(epoch from(least(coalesce(p.ended_at,now()),b)-greatest(p.started_at,a)))) seconds
  from public.inspection_pauses p join public.inspections i on i.id=p.inspection_id
  where i.deleted_at is null and p.started_at<least(b,now()) and coalesce(p.ended_at,now())>a group by p.reason_snapshot
 )
 select (to_jsonb(totals)-'seconds')||jsonb_build_object('net_hours',totals.seconds/3600,'productivity',totals.meters*3600/nullif(totals.seconds,0),
 'trend',coalesce((select jsonb_agg(jsonb_build_object('day',day_key,'pieces',pieces,'meters',meters,'second_meters',second_meters) order by day_key) from daily),'[]'),
 'pauses',coalesce((select jsonb_agg(pause_groups order by seconds desc) from pause_groups),'[]'))
 into out_data from totals;
 return out_data;
end $$;
create index pauses_period_idx on public.inspection_pauses(started_at,ended_at);
