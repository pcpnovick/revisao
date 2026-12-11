create function public.traceability_report(code text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); p public.fabric_pieces; source jsonb; result jsonb;
begin
 select * into p from public.fabric_pieces where codigo_barras=btrim(code,E' \t\r\n');
 if not found then raise exception 'NOT_FOUND'; end if;
 select jsonb_build_object('file',f.original_name,'page',i.page_no,'block',i.block_no,'print_date',p.data_impressao,
  'imported_at',b.committed_at,'official_order',o.numero_op,'parser',b.parser_version)
 into source from public.import_items i join public.import_files f on f.id=i.file_id join public.imports b on b.id=f.import_id
 left join public.production_orders o on o.id=p.production_order_id where i.id=p.source_item_id;
 with reviews as (
  select i.id,i.status,i.started_at,i.finished_at,i.expected_meters,i.actual_meters,i.is_second_quality,i.second_quality_reason,
   i.is_current_result,i.deleted_at,m.name machine,pr.full_name reviewer
  from public.inspections i join public.machines m on m.id=i.current_machine_id join public.profiles pr on pr.id=i.current_reviewer_id
  where i.piece_id=p.id order by i.started_at desc,i.id limit 100
 ), threads as (
  select kind,position,sequence,fio,descricao,lote,quantidade
  from public.piece_yarns where piece_id=p.id order by kind,position limit 200
 )
 select jsonb_build_object('piece',to_jsonb(p)-array['deleted_by','source_item_id'],'source',source,
 'reviews',coalesce((select jsonb_agg(to_jsonb(reviews) order by started_at desc,id) from reviews),'[]'),
 'yarns',coalesce((select jsonb_agg(to_jsonb(threads) order by kind,position) from threads),'[]'))
 into result;
 return result;
end $$;
revoke all on function public.traceability_report(text) from public,anon;
grant execute on function public.traceability_report(text) to authenticated;

create or replace function private.board_changed() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform realtime.send('{}'::jsonb,case when tg_table_name='pcp_requests' then 'pcp_changed' else 'inventory_changed' end,'revisao:board',true);
 return null;
end $$;

create function public.terminal_resources() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); response jsonb;
begin
 select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'code',m.code,'name',m.name,
 'busy',exists(select 1 from public.inspections i where i.current_machine_id=m.id and i.status='running' and i.deleted_at is null))
 order by m.code),'[]') into response from public.machines m where m.active;
 return response;
end $$;
revoke all on function public.terminal_resources() from public,anon;
grant execute on function public.terminal_resources() to authenticated;
