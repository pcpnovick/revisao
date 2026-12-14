create function public.machine_production_report(first_day date,last_day date,machine uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb; start_utc timestamptz; end_utc timestamptz;
begin
  perform private.require_actor(true);
  if first_day is null or last_day is null or last_day-first_day not between 0 and 366 then
    raise exception 'VALIDATION: intervalo inválido';
  end if;
  if machine is not null and not exists(select from public.machines m where m.id=machine) then
    raise exception 'VALIDATION: revisadeira inválida';
  end if;
  start_utc:=first_day::timestamp at time zone 'America/Sao_Paulo';
  end_utc:=(last_day+1)::timestamp at time zone 'America/Sao_Paulo';
  with cohort as (
    select i.current_machine_id machine_id,i.actual_meters,i.expected_meters,i.is_second_quality,
      (i.finished_at at time zone 'America/Sao_Paulo')::date day_key,
      coalesce((select sum(extract(epoch from s.ended_at-s.started_at))
        from public.inspection_segments s where s.inspection_id=i.id),0) seconds
    from public.inspections i
    where i.status='completed' and i.is_current_result and i.deleted_at is null
      and i.finished_at>=start_utc and i.finished_at<end_utc
      and (machine is null or i.current_machine_id=machine)
  ), aggregates as (
    select machine_id,day_key,grouping(machine_id,day_key) level,
      count(*) pieces,coalesce(sum(actual_meters),0) meters,coalesce(sum(expected_meters),0) expected,
      count(*) filter(where is_second_quality) second_pieces,
      coalesce(sum(actual_meters) filter(where is_second_quality),0) second_meters,
      coalesce(sum(seconds),0)/3600 net_hours,
      sum(actual_meters)*3600/nullif(sum(seconds),0) productivity
    from cohort group by grouping sets ((),(machine_id),(day_key))
  ), machine_rows as (
    select m.id,m.code,m.name,m.active, a.pieces,a.meters,a.expected,a.second_pieces,a.second_meters,a.net_hours,a.productivity
    from aggregates a join public.machines m on m.id=a.machine_id where a.level=1
  )
  select jsonb_build_object(
    'totals',(select to_jsonb(a)-array['machine_id','day_key','level'] from aggregates a where a.level=3),
    'machines',coalesce((select jsonb_agg(to_jsonb(m) order by m.code,m.id) from machine_rows m),'[]'),
    'daily',coalesce((select jsonb_agg(to_jsonb(a)-array['machine_id','level'] order by a.day_key) from aggregates a where a.level=2),'[]'))
  into result;
  return result;
end $$;
revoke all on function public.machine_production_report(date,date,uuid) from public,anon;
grant execute on function public.machine_production_report(date,date,uuid) to authenticated;
