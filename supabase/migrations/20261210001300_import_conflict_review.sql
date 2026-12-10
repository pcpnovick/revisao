create function public.import_conflicts(batch uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); response jsonb;
begin
 with conflicts as (
  select i.id,i.normalized_data candidate,p.updated_at expected_version,
   to_jsonb(p)-array['id','source_item_id','created_at','updated_at','deleted_by'] current_piece
  from public.import_items i join public.import_files f on f.id=i.file_id
  join public.fabric_pieces p on p.codigo_barras=i.normalized_data->>'codigo_barras'
  where f.import_id=batch and i.outcome='conflict'
  order by p.codigo_barras,i.id limit 100
 )
 select coalesce(jsonb_agg(to_jsonb(conflicts)),'[]') into response from conflicts;
 return response;
end $$;

create function public.resolve_import_conflict(target uuid, expected_version timestamptz,reason text, request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); receipt jsonb; previous public.fabric_pieces; result jsonb;
 item_row public.import_items; prior_yarns jsonb; new_yarns jsonb; patch jsonb;
begin
 receipt:=private.reserve(actor,request_id,'resolve_import_conflict',jsonb_build_array(target,expected_version,reason));
 if receipt is not null then return receipt; end if;
 if nullif(btrim(reason),'') is null then raise exception 'VALIDATION: informe a justificativa'; end if;
 select i.* into item_row from public.import_items i
 join public.import_files f on f.id=i.file_id join public.imports b on b.id=f.import_id
 where i.id=target and i.outcome='conflict' and b.status='committed' for update of i;
 if not found then raise exception 'CONFLICT: divergência já tratada ou indisponível'; end if;
 select p.* into previous from public.fabric_pieces p where p.codigo_barras=item_row.normalized_data->>'codigo_barras' and p.deleted_at is null for update;
 if not found then raise exception 'CONFLICT: cadastro arquivado'; end if;
 select coalesce(jsonb_object_agg(k,v),'{}') into patch from jsonb_each(item_row.normalized_data) x(k,v)
 where k in ('tear','artigo','situacao_microdata','cor','batidas','descricao_artigo','descricao_cor','metragem_prevista','rolo_urdume','item','numero_peca','ligamento_tear','pedido','cliente');
 perform public.correct_piece(previous.id,patch,expected_version,reason,gen_random_uuid());
 select coalesce(jsonb_agg(to_jsonb(p) order by p.kind,p.position),'[]') into prior_yarns from public.piece_yarns p where p.piece_id=previous.id;
 delete from public.piece_yarns where piece_id=previous.id;
 insert into public.piece_yarns(piece_id,kind,position,sequence,fio,descricao,lote,quantidade)
 select previous.id,y.kind,y.position,y.sequence,y.fio,y.descricao,y.lote,y.quantidade
 from jsonb_to_recordset(coalesce(item_row.raw_data->'yarns','[]'))
 as y(kind text,position int,sequence text,fio text,descricao text,lote text,quantidade numeric);
 update public.fabric_pieces p set source_item_id=target,
  data_impressao=(item_row.normalized_data->>'data_impressao')::date,updated_at=clock_timestamp()
 where p.id=previous.id returning to_jsonb(p) into result;
 update public.import_items set outcome='resolved' where id=target;
 select coalesce(jsonb_agg(to_jsonb(p) order by p.kind,p.position),'[]') into new_yarns from public.piece_yarns p where p.piece_id=previous.id;
 perform private.audit('resolve_conflict','piece',previous.id,jsonb_build_object('piece',to_jsonb(previous),'yarns',prior_yarns),
 jsonb_build_object('piece',result,'yarns',new_yarns,'import_item_id',target),reason);
 return private.receipt(actor,request_id,result);
end $$;
revoke all on function public.import_conflicts(uuid),public.resolve_import_conflict(uuid,timestamptz,text,uuid) from public,anon;
grant execute on function public.import_conflicts(uuid),public.resolve_import_conflict(uuid,timestamptz,text,uuid) to authenticated;

create function public.reviewable_imports() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); response jsonb;
begin
 with pending as (
  select b.id,b.committed_at,count(*) as conflicts
  from public.imports b join public.import_files f on f.import_id=b.id join public.import_items i on i.file_id=f.id
  where b.status='committed' and i.outcome='conflict'
  group by b.id order by b.committed_at desc limit 20
 )
 select coalesce(jsonb_agg(to_jsonb(pending) order by committed_at desc),'[]') into response from pending;
 return response;
end $$;
revoke all on function public.reviewable_imports() from public,anon;
grant execute on function public.reviewable_imports() to authenticated;
