create function public.filter_choices(scope text, dimension text, search text default '')
returns table(value text) language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); admin boolean:=private.active_role()='admin';
begin
 if scope not in ('board','history') or dimension not in ('tear','artigo','cor','cliente','pedido','item','numero_peca','ligamento_tear','numero_op','situacao_microdata','revisor','revisadeira','motivo')
 or length(coalesce(search,''))>100 then raise exception 'VALIDATION: filtro inválido'; end if;
 return query
 with candidates as (
  select case when dimension='numero_op' then o.numero_op else to_jsonb(p)->>dimension end as label from public.fabric_pieces p
  left join public.production_orders o on o.id=p.production_order_id and o.deleted_at is null
  where scope='board' and not (dimension in ('revisor','revisadeira','motivo')) and p.deleted_at is null
  union all
  select case dimension when 'revisor' then pr.full_name when 'revisadeira' then m.name
    when 'motivo' then pa.reason_snapshot when 'numero_op' then official.numero_op else i.piece_snapshot->>dimension end
  from public.inspections i
  join public.fabric_pieces p on p.id=i.piece_id
  join public.profiles pr on pr.id=i.current_reviewer_id join public.machines m on m.id=i.current_machine_id
  left join public.production_orders official on official.id::text=i.piece_snapshot->>'production_order_id'
  left join public.inspection_pauses pa on dimension='motivo' and pa.inspection_id=i.id
    and (scope='history' or pa.ended_at is null)
  where i.deleted_at is null and (
   (scope='board' and dimension in ('revisor','revisadeira','motivo') and p.deleted_at is null
      and (i.is_current_result or i.status in ('running','paused')))
   or (scope='history' and (admin or actor in(i.current_reviewer_id,i.started_by,i.finished_by)
       or exists(select 1 from public.inspection_segments s where s.inspection_id=i.id and s.reviewer_id=actor)))
  )
 )
 select distinct label from candidates
 where nullif(btrim(label),'') is not null and strpos(lower(label),lower(coalesce(search,'')))>0
 order by label limit 30;
end $$;
revoke all on function public.filter_choices(text,text,text) from public,anon;
grant execute on function public.filter_choices(text,text,text) to authenticated;

create or replace function public.get_history(first_day date,last_day date,search text,filters jsonb,after_date timestamptz default null,after_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); has_admin boolean:=private.active_role()='admin'; response jsonb;
 start_utc timestamptz:=first_day::timestamp at time zone 'America/Sao_Paulo';
 end_utc timestamptz:=(last_day+1)::timestamp at time zone 'America/Sao_Paulo';
begin
 if first_day is null or last_day is null or last_day-first_day not between 0 and 366
  or jsonb_typeof(filters) is distinct from 'object' or coalesce(length(search),0)>120 or (after_date is null)<>(after_id is null)
 then raise exception 'VALIDATION: filtros inválidos'; end if;
 with scoped as (
  select i.id,i.status,i.started_at,i.finished_at,i.expected_meters,i.actual_meters,i.is_second_quality,
   i.second_quality_reason,i.observations,i.updated_at,i.piece_snapshot,i.current_reviewer_id,i.current_machine_id,
   coalesce(i.finished_at,i.started_at) history_date,m.name machine,p.full_name reviewer
  from public.inspections i join public.machines m on m.id=i.current_machine_id join public.profiles p on p.id=i.current_reviewer_id
  left join public.production_orders official on official.id::text=i.piece_snapshot->>'production_order_id'
  where i.deleted_at is null and coalesce(i.finished_at,i.started_at)>=start_utc and coalesce(i.finished_at,i.started_at)<end_utc
   and (has_admin or actor in(i.current_reviewer_id,i.started_by,i.finished_by)
      or exists(select 1 from public.inspection_segments s where s.inspection_id=i.id and s.reviewer_id=actor))
   and (after_date is null or (coalesce(i.finished_at,i.started_at),i.id)<(after_date,after_id))
   and (coalesce(search,'')='' or strpos(lower(concat_ws(' ',i.piece_snapshot->>'codigo_barras',i.piece_snapshot->>'artigo',
       i.piece_snapshot->>'descricao_completa',i.piece_snapshot->>'cliente',i.piece_snapshot->>'pedido',official.numero_op)),lower(search))>0)
   and (case jsonb_typeof(filters->'status') when 'array' then
       filters->'status'='[]' or (filters->'status')?i.status::text
       else coalesce(filters->>'status','')='' or i.status::text=filters->>'status' end)
   and (case jsonb_typeof(filters->'quality') when 'array' then
       filters->'quality'='[]' or (filters->'quality')?i.is_second_quality::text
       else coalesce(filters->>'quality','')='' or i.is_second_quality::text=filters->>'quality' end)
   and not exists(
    select 1 from jsonb_each(filters) as f(k,v)
    where k in ('tear','artigo','cor','cliente','pedido','item','numero_peca','ligamento_tear','numero_op','situacao_microdata')
     and case when jsonb_typeof(v)='array' then jsonb_array_length(v)>0 else false end and not (v?coalesce(case when k='numero_op' then official.numero_op else i.piece_snapshot->>k end,''))
   )
   and (coalesce(filters->'revisor','[]')='[]' or (filters->'revisor')?p.full_name)
   and (coalesce(filters->'revisadeira','[]')='[]' or (filters->'revisadeira')?m.name)
   and (coalesce(filters->'motivo','[]')='[]' or exists(select 1 from public.inspection_pauses reason
     where reason.inspection_id=i.id and (filters->'motivo')?reason.reason_snapshot))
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

create or replace function public.board_page(state text,search text,days int,filters jsonb,cursor_code text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); response jsonb;
 cut timestamptz:=(((now() at time zone 'America/Sao_Paulo')::date-(days-1))::timestamp at time zone 'America/Sao_Paulo');
 running_limit int:=coalesce((select value::text::int from public.app_settings where key='long_running_hours'),12);
 pause_limit int:=coalesce((select value::text::int from public.app_settings where key='long_paused_hours'),24);
begin
 if state not in ('waiting','running','paused','completed') or days not between 1 and 366 or coalesce(length(search),0)>120
 or jsonb_typeof(filters) is distinct from 'object' then raise exception 'VALIDATION: filtros inválidos'; end if;
 with waiting as (
  select p.id piece_id,null::uuid inspection_id from public.fabric_pieces p where state='waiting' and p.deleted_at is null
  and not exists(select 1 from public.inspections i where i.piece_id=p.id and i.deleted_at is null and (i.status in ('running','paused') or i.is_current_result))
 ), underway as (
  select i.piece_id,i.id inspection_id from public.inspections i where state in ('running','paused') and i.deleted_at is null
  and i.status=case when state='running' then 'running'::public.inspection_status else 'paused'::public.inspection_status end
 ), finished as (
  select i.piece_id,i.id inspection_id from public.inspections i
  where state='completed' and i.deleted_at is null and i.status='completed' and i.is_current_result and i.finished_at>=cut
   and not exists(select 1 from public.inspections active where active.piece_id=i.piece_id and active.deleted_at is null and active.status in ('running','paused'))
 ), chosen as (
  select * from waiting union all select * from underway union all select * from finished
 ), visible as (
  select p.codigo_barras,p.artigo,p.tear,p.cor,p.situacao_microdata,p.cliente,p.pedido,p.item,p.numero_peca,p.ligamento_tear,
   p.descricao_completa,o.numero_op,coalesce(i.expected_meters,p.metragem_prevista) metragem_prevista,
   i.actual_meters,i.is_second_quality,i.started_at,i.finished_at,i.current_reviewer_id=actor as own,
   m.name machine,pr.full_name reviewer,pa.reason_snapshot pause_reason,
   case when i.id is not null then extract(epoch from coalesce(i.finished_at,now())-i.started_at)::int end elapsed_seconds,
   coalesce((i.status='running' and now()-i.started_at>=make_interval(hours=>running_limit))
   or (i.status='paused' and now()-pa.started_at>=make_interval(hours=>pause_limit)),false) age_warning
  from chosen c join public.fabric_pieces p on p.id=c.piece_id
  left join public.production_orders o on o.id=p.production_order_id and o.deleted_at is null
  left join public.inspections i on i.id=c.inspection_id
  left join public.machines m on m.id=i.current_machine_id
  left join public.profiles pr on pr.id=i.current_reviewer_id
  left join public.inspection_pauses pa on pa.inspection_id=i.id and pa.ended_at is null
  where p.deleted_at is null and (coalesce(search,'')='' or strpos(lower(concat_ws(' ',p.codigo_barras,o.numero_op,p.artigo,p.descricao_completa,p.cliente,p.pedido)),lower(search))>0)
  and (coalesce((filters->>'own')::boolean,false)=false or i.current_reviewer_id=actor)
  and (case jsonb_typeof(filters->'quality') when 'array' then
       filters->'quality'='[]' or (filters->'quality')?i.is_second_quality::text
       else coalesce(filters->>'quality','')='' or i.is_second_quality::text=filters->>'quality' end)
  and not exists(
   select 1 from jsonb_each(filters) f(k,v)
   where k in ('tear','artigo','cor','cliente','pedido','item','numero_peca','ligamento_tear','numero_op','situacao_microdata','revisor','revisadeira','motivo')
   and case when jsonb_typeof(v)='array' then jsonb_array_length(v)>0 else false end
   and not(v?coalesce(case k when 'revisor' then pr.full_name when 'revisadeira' then m.name when 'motivo' then pa.reason_snapshot when 'numero_op' then o.numero_op
    else to_jsonb(p)->>k end,''))
  )
 ), pg as (
  select * from visible where cursor_code is null or codigo_barras>cursor_code order by codigo_barras limit 25
 )
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(pg) order by codigo_barras) from pg),'[]'),
 'count',count(*),'meters',coalesce(sum(case when state='completed' then actual_meters else metragem_prevista end),0),
 'next_cursor',(select max(codigo_barras) from pg),'server_time',now())
 into response from visible;
 return response;
end $$;

create function public.inventory_aging(dimension text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); result jsonb;
 running_limit int:=coalesce((select value::text::int from public.app_settings where key='long_running_hours'),12);
 pause_limit int:=coalesce((select value::text::int from public.app_settings where key='long_paused_hours'),24);
begin
 if dimension not in ('tear','artigo','cor','cliente','pedido','revisor','revisadeira') then raise exception 'VALIDATION: dimensão inválida'; end if;
 with inventory as (
  select coalesce(nullif(case dimension when 'revisor' then pr.full_name when 'revisadeira' then m.name else to_jsonb(p)->>dimension end,''),'Sem informação') label,
   coalesce(i.status::text,'waiting') state,coalesce(i.expected_meters,p.metragem_prevista) expected,
   greatest(extract(epoch from now()-coalesce(pa.started_at,i.started_at,p.created_at))/3600,0) age_hours,
   case i.status when 'running' then now()-i.started_at>=make_interval(hours=>running_limit)
    when 'paused' then now()-pa.started_at>=make_interval(hours=>pause_limit) else false end age_warning
  from public.fabric_pieces p
  left join public.inspections i on i.piece_id=p.id and i.deleted_at is null and i.status in ('running','paused')
  left join public.profiles pr on pr.id=i.current_reviewer_id left join public.machines m on m.id=i.current_machine_id
  left join public.inspection_pauses pa on pa.inspection_id=i.id and pa.ended_at is null
  where p.deleted_at is null and (i.id is not null or not exists(select 1 from public.inspections done
    where done.piece_id=p.id and done.is_current_result and done.deleted_at is null))
 ), grouped as (
  select label,state,count(*) pieces,sum(expected) meters, count(*) filter(where expected=0) zero_expected,
   round(avg(age_hours),1) average_hours,round(max(age_hours),1) oldest_hours,count(*) filter(where age_warning) age_alerts
  from inventory group by label,state
 ), page as (select * from grouped order by pieces desc,label,state limit 100)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page) order by pieces desc,label,state) from page),'[]'),
  'pieces',coalesce(sum(pieces),0),'zero_expected',coalesce(sum(zero_expected),0),'groups',count(*)) into result from grouped;
 return result;
end $$;
revoke all on function public.inventory_aging(text) from public,anon;
grant execute on function public.inventory_aging(text) to authenticated;
