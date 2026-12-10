create function public.get_history(first_day date,last_day date,search text,filters jsonb,after_date timestamptz default null,after_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); has_admin boolean:=private.active_role()='admin'; response jsonb;
 start_utc timestamptz:=first_day::timestamp at time zone 'America/Sao_Paulo';
 end_utc timestamptz:=(last_day+1)::timestamp at time zone 'America/Sao_Paulo';
begin
 if first_day is null or last_day is null or last_day-first_day not between 0 and 366
  or coalesce(length(search),0)>120 or (after_date is null)<>(after_id is null)
 then raise exception 'VALIDATION: filtros inválidos'; end if;
 with scoped as (
  select i.id,i.status,i.started_at,i.finished_at,i.expected_meters,i.actual_meters,i.is_second_quality,
   i.second_quality_reason,i.observations,i.updated_at,i.piece_snapshot,i.current_reviewer_id,i.current_machine_id,
   coalesce(i.finished_at,i.started_at) history_date,m.name machine,p.full_name reviewer
  from public.inspections i join public.machines m on m.id=i.current_machine_id join public.profiles p on p.id=i.current_reviewer_id
  where i.deleted_at is null and coalesce(i.finished_at,i.started_at)>=start_utc and coalesce(i.finished_at,i.started_at)<end_utc
   and (has_admin or actor in(i.current_reviewer_id,i.started_by,i.finished_by)
      or exists(select 1 from public.inspection_segments s where s.inspection_id=i.id and s.reviewer_id=actor))
   and (after_date is null or (coalesce(i.finished_at,i.started_at),i.id)<(after_date,after_id))
   and (coalesce(search,'')='' or strpos(lower(concat_ws(' ',i.piece_snapshot->>'codigo_barras',i.piece_snapshot->>'artigo',
       i.piece_snapshot->>'descricao_completa',i.piece_snapshot->>'cliente',i.piece_snapshot->>'pedido')),lower(search))>0)
   and (coalesce(filters->>'status','')='' or i.status::text=filters->>'status')
   and (coalesce(filters->>'quality','')='' or i.is_second_quality::text=filters->>'quality')
   and not exists(
    select 1 from jsonb_each(filters) as f(k,v)
    where k in ('tear','artigo','cor','cliente','pedido','item','numero_peca','ligamento_tear','situacao_microdata')
     and jsonb_typeof(v)='array' and jsonb_array_length(v)>0 and not (v?coalesce(i.piece_snapshot->>k,''))
   )
  order by history_date desc,i.id desc limit 25
 ), times as (
  select scoped.*,
   extract(epoch from coalesce(scoped.finished_at,now())-scoped.started_at)::int as elapsed_seconds,
   coalesce((select sum(extract(epoch from coalesce(ended_at,now())-started_at)) from public.inspection_segments where inspection_id=scoped.id),0)::int as work_seconds,
   coalesce((select sum(extract(epoch from coalesce(ended_at,now())-started_at)) from public.inspection_pauses where inspection_id=scoped.id),0)::int as pause_seconds
  from scoped
 )
 select coalesce(jsonb_agg(to_jsonb(times) order by history_date desc,id desc),'[]') into response from times;
 return response;
end $$;
create index inspections_history_date_idx on public.inspections((coalesce(finished_at,started_at)) desc,id desc) where deleted_at is null;
revoke all on function public.get_history(date,date,text,jsonb,timestamptz,uuid) from public,anon;
grant execute on function public.get_history(date,date,text,jsonb,timestamptz,uuid) to authenticated;
