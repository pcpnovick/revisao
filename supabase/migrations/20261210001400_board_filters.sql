create function public.board_page(state text,search text,days int,filters jsonb,cursor_code text default null)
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
  and (coalesce(filters->>'quality','')='' or i.is_second_quality::text=filters->>'quality')
  and not exists(
   select 1 from jsonb_each(filters) f(k,v)
   where k in ('tear','artigo','cor','cliente','pedido','item','numero_peca','ligamento_tear','situacao_microdata','revisor','revisadeira','motivo')
   and jsonb_typeof(v)='array' and jsonb_array_length(v)>0
   and not(v?coalesce(case k when 'revisor' then pr.full_name when 'revisadeira' then m.name when 'motivo' then pa.reason_snapshot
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
revoke all on function public.board_page(text,text,int,jsonb,text) from public,anon;
grant execute on function public.board_page(text,text,int,jsonb,text) to authenticated;
