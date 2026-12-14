alter table public.imports alter column created_by drop not null;
alter table public.imports add column source_system text not null default 'manual';
alter table public.imports add constraint imports_source_actor_check
  check ((source_system='manual' and created_by is not null) or (source_system='kanban' and created_by is null));
alter table public.audit_logs add column source_system text not null default 'manual' check(source_system in ('manual','kanban'));
alter table public.pcp_requests add column resolution_source text check(resolution_source in ('manual','kanban','manual_registry'));

create function private.stage_import_as(batch uuid, files jsonb, actor uuid, origin text)
returns uuid language plpgsql security definer set search_path='' as $$
declare f jsonb; i jsonb; file_id uuid; item_count integer:=0;
begin
 if jsonb_typeof(files)<>'array' or jsonb_array_length(files) not between 1 and 10 then raise exception 'VALIDATION: limite de arquivos'; end if;
 insert into public.imports(id,created_by,source_system,status,parser_version) values(batch,actor,origin,'validating','microdata-v1');
 for f in select value from jsonb_array_elements(files) loop
  if f->>'sha256' !~ '^[0-9a-f]{64}$' or (f->>'page_count')::int not between 1 and 100 then raise exception 'VALIDATION: arquivo inválido'; end if;
  if not exists(select 1 from storage.objects where bucket_id='microdata-pdfs' and name=batch::text||'/'||(f->>'sha256')||'.pdf') then raise exception 'VALIDATION: original ausente'; end if;
  insert into public.import_files(import_id,original_name,storage_path,sha256,page_count)
  values(batch,f->>'name',batch::text||'/'||(f->>'sha256')||'.pdf',f->>'sha256',(f->>'page_count')::int) returning id into file_id;
  for i in select value from jsonb_array_elements(f->'pieces') loop
   item_count:=item_count+1;
   if item_count>1000 then raise exception 'VALIDATION: limite de 1.000 fichas'; end if;
   insert into public.import_items(file_id,page_no,block_no,raw_data,normalized_data,issues,selected)
   values(file_id,(i#>>'{normalized,pagina_origem}')::int,(i#>>'{normalized,posicao_na_pagina}')::int,
   jsonb_build_object('points',i->'raw','yarns',i->'yarns'),i->'normalized',i->'issues',coalesce((i->>'selected')::boolean,true));
  end loop;
 end loop;
 if item_count=0 then raise exception 'VALIDATION: lote vazio'; end if;
 update public.imports set status='ready' where id=batch;
 return batch;
end $$;

create function private.commit_import_as(batch uuid, request_id uuid, actor uuid, origin text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare receipt_data jsonb; b public.imports; item_row public.import_items;
 old public.fabric_pieces; n public.fabric_pieces; row_data jsonb; inserted int:=0; same int:=0; rejected int:=0; conflicts int:=0;
 meters numeric:=0; yarn jsonb;
begin
 if origin='manual' then receipt_data:=private.reserve(actor,request_id,'import',to_jsonb(batch)); end if;
 if receipt_data is not null then return receipt_data; end if;
 select * into b from public.imports where id=batch for update;
 if b.source_system is distinct from origin then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if b.status='committed' then
  if origin='manual' then return private.receipt(actor,request_id,b.result); end if;
  return b.result;
 end if;
 if b.status is distinct from 'ready' then raise exception 'CONFLICT: lote indisponível'; end if;
 for item_row in select i.* from public.import_items i join public.import_files f on f.id=i.file_id where f.import_id=batch
 order by i.normalized_data->>'codigo_barras',i.id loop
  row_data:=item_row.normalized_data;
  if not item_row.selected then
   rejected:=rejected+1;
   update public.import_items set outcome='skipped' where id=item_row.id;
   continue;
  end if;
  if exists(select 1 from jsonb_array_elements(item_row.issues) as issue where issue->>'severity'='error')
   or coalesce(row_data->>'codigo_barras','') !~ '^[0-9]{15}$'
   or exists(select 1 from unnest(array['tear','artigo','situacao_microdata','cor','descricao_artigo','descricao_completa','item','numero_peca','ligamento_tear']) k
      where nullif(btrim(row_data->>k),'') is null)
   or jsonb_typeof(row_data->'batidas') is distinct from 'number' or jsonb_typeof(row_data->'metragem_prevista') is distinct from 'number'
   or (row_data->>'batidas')::numeric not between 0 and 9999999.999 or (row_data->>'metragem_prevista')::numeric not between 0 and 99999999999.999
   or scale((row_data->>'batidas')::numeric)>3 or scale((row_data->>'metragem_prevista')::numeric)>3
  then raise exception 'VALIDATION: ficha selecionada inválida'; end if;
  perform pg_advisory_xact_lock(hashtextextended(row_data->>'codigo_barras',610));
  n:=jsonb_populate_record(null::public.fabric_pieces,row_data);
  select * into old from public.fabric_pieces where codigo_barras=n.codigo_barras for update;
  if found then
   if old.deleted_at is null and (select to_jsonb(existing.normalized_data)-array['arquivo_origem','pagina_origem','posicao_na_pagina','data_impressao']
     from public.import_items existing where existing.id=old.source_item_id)=row_data-array['arquivo_origem','pagina_origem','posicao_na_pagina','data_impressao'] then
    same:=same+1;
    update public.import_items set outcome='identical' where id=item_row.id;
   else
    conflicts:=conflicts+1;
    update public.import_items set outcome='conflict' where id=item_row.id;
   end if;
   continue;
  end if;
  insert into public.fabric_pieces(codigo_barras,tear,artigo,situacao_microdata,cor,batidas,descricao_artigo,descricao_cor,descricao_completa,metragem_prevista,
    rolo_urdume,item,numero_peca,ligamento_tear,pedido,cliente,lote_tecelagem,data_impressao,source_item_id)
  values(n.codigo_barras,n.tear,n.artigo,n.situacao_microdata,n.cor,n.batidas,n.descricao_artigo,n.descricao_cor,n.descricao_completa,n.metragem_prevista,
    n.rolo_urdume,n.item,n.numero_peca,n.ligamento_tear,n.pedido,n.cliente,n.lote_tecelagem,n.data_impressao,item_row.id) returning * into n;
  for yarn in select value from jsonb_array_elements(item_row.raw_data->'yarns') loop
   insert into public.piece_yarns(piece_id,kind,position,sequence,fio,descricao,lote,quantidade)
   values(n.id,yarn->>'kind',(yarn->>'position')::int,yarn->>'sequence',yarn->>'fio',yarn->>'descricao',yarn->>'lote',(yarn->>'quantidade')::numeric);
  end loop;
  update public.pcp_requests set status='resolved',piece_id=n.id,resolved_at=now(),resolved_by=actor,resolution_source=origin where barcode=n.codigo_barras and status='pending';
  update public.import_items set outcome='inserted' where id=item_row.id;
  inserted:=inserted+1; meters:=meters+n.metragem_prevista;
 end loop;
 receipt_data:=jsonb_build_object('novas',inserted,'iguais',same,'conflitos',conflicts,'omitidas',rejected,'metros_novos',meters);
 update public.imports set status='committed',committed_at=now(),result=receipt_data where id=batch;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,after_data,source_system)
 values(actor,'commit','import',batch,receipt_data,origin);
 if origin='manual' then return private.receipt(actor,request_id,receipt_data); end if;
 return receipt_data;
end $$;

revoke all on function private.stage_import_as(uuid,jsonb,uuid,text),private.commit_import_as(uuid,uuid,uuid,text)
from public,anon,authenticated,service_role;

create or replace function private.stage_import(batch uuid,files jsonb) returns uuid
language sql security definer set search_path='' as $$
 select private.stage_import_as(batch,files,private.require_actor(true),'manual')
$$;
create or replace function private.commit_import(batch uuid,request_id uuid) returns jsonb
language sql security definer set search_path='' as $$
 select private.commit_import_as(batch,request_id,private.require_actor(true),'manual')
$$;
