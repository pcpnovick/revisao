insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('microdata-pdfs','microdata-pdfs',false,26214400,array['application/pdf']);
create policy microdata_read on storage.objects for select to authenticated
using(bucket_id='microdata-pdfs' and (select private.active_role())='admin');
create policy microdata_upload on storage.objects for insert to authenticated
with check(bucket_id='microdata-pdfs' and (select private.active_role())='admin'
and name ~ '^[0-9a-f-]{36}/[0-9a-f]{64}\.pdf$');

create function public.stage_import(batch uuid, files jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); f jsonb; i jsonb; file_id uuid; item_count integer:=0;
begin
 if jsonb_typeof(files)<>'array' or jsonb_array_length(files) not between 1 and 10 then raise exception 'VALIDATION: limite de arquivos'; end if;
 insert into public.imports(id,created_by,status,parser_version) values(batch,actor,'validating','microdata-v1');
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

create function public.commit_import(batch uuid, request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); receipt_data jsonb; b public.imports; item_row public.import_items;
 old public.fabric_pieces; n public.fabric_pieces; row_data jsonb; inserted int:=0; same int:=0; rejected int:=0; conflicts int:=0;
 meters numeric:=0; yarn jsonb;
begin
 receipt_data:=private.reserve(actor,request_id,'import',to_jsonb(batch));
 if receipt_data is not null then return receipt_data; end if;
 select * into b from public.imports where id=batch for update;
 if b.status='committed' then return private.receipt(actor,request_id,b.result); end if;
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
  update public.pcp_requests set status='resolved',piece_id=n.id,resolved_at=now(),resolved_by=actor where barcode=n.codigo_barras and status='pending';
  update public.import_items set outcome='inserted' where id=item_row.id;
  inserted:=inserted+1; meters:=meters+n.metragem_prevista;
 end loop;
 receipt_data:=jsonb_build_object('novas',inserted,'iguais',same,'conflitos',conflicts,'omitidas',rejected,'metros_novos',meters);
 update public.imports set status='committed',committed_at=now(),result=receipt_data where id=batch;
 perform private.audit('commit','import',batch,null,receipt_data);
 return private.receipt(actor,request_id,receipt_data);
end $$;

create function public.request_piece_registration(code text, machine uuid, request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); clean text:=btrim(code,E' \t\r\n'); result jsonb; p uuid; r uuid;
begin
 result:=private.reserve(actor,request_id,'pcp',jsonb_build_array(clean,machine));
 if result is not null then return result; end if;
 if clean is null or clean !~ '^[A-Za-z0-9._-]{3,64}$' then raise exception 'VALIDATION: código inválido'; end if;
 if not exists(select 1 from public.machines where id=machine and active) then raise exception 'VALIDATION: revisadeira inválida'; end if;
 perform pg_advisory_xact_lock(hashtextextended(clean,610));
 select id into p from public.fabric_pieces where codigo_barras=clean and deleted_at is null;
 if found then return private.receipt(actor,request_id,jsonb_build_object('found',true,'piece_id',p)); end if;
 insert into public.pcp_requests as requests(barcode,requested_by,machine_id) values(clean,actor,machine)
 on conflict(barcode) where status='pending' do update set occurrences=requests.occurrences+1,last_requested_at=now() returning id into r;
 insert into public.pcp_request_events(request_id,requester_id,machine_id) values(r,actor,machine);
 return private.receipt(actor,request_id,jsonb_build_object('found',false,'id',r));
end $$;

create function public.operational_board(state text, search text default '', page_number int default 0, days int default 30) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); result jsonb;
begin
 if state not in ('waiting','running','paused','completed') or page_number not between 0 and 10000 or days not between 1 and 366
 or length(search)>120 then raise exception 'VALIDATION: filtro inválido'; end if;
 with matching as (
 select p.codigo_barras,p.tear,p.artigo,p.cor,p.cliente,p.pedido,p.descricao_completa,p.situacao_microdata,p.item,p.numero_peca,
 p.metragem_prevista,i.actual_meters,i.started_at,i.finished_at,i.is_second_quality,i.current_reviewer_id=actor as own,
 m.name as machine, pr.full_name as reviewer, pa.reason_snapshot as pause_reason
 from public.fabric_pieces p
 left join lateral (select * from public.inspections
  where piece_id=p.id and deleted_at is null and (status in ('running','paused') or is_current_result)
  order by is_current_result limit 1) i on true
 left join public.machines m on m.id=i.current_machine_id
 left join public.profiles pr on pr.id=i.current_reviewer_id
 left join public.inspection_pauses pa on pa.inspection_id=i.id and pa.ended_at is null
 where p.deleted_at is null and coalesce(i.status::text,'waiting')=state
 and (state<>'completed' or i.finished_at>=(((now() at time zone 'America/Sao_Paulo')::date-(days-1))::timestamp at time zone 'America/Sao_Paulo'))
 and (search='' or strpos(lower(concat_ws(' ',p.codigo_barras,p.artigo,p.descricao_completa,p.cliente,p.pedido)),lower(search))>0)
 ), page as (select * from matching order by codigo_barras limit 25 offset page_number*25)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page) order by codigo_barras) from page),'[]'),
 'count',count(*),'meters',coalesce(sum(case when state='completed' then actual_meters else metragem_prevista end),0),'server_time',now())
 into result from matching;
 return result;
end $$;

create function public.dashboard_summary(first_day date,last_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); a timestamptz:=first_day::timestamp at time zone 'America/Sao_Paulo';
 b timestamptz:=(last_day+1)::timestamp at time zone 'America/Sao_Paulo'; out_data jsonb;
begin
 if a is null or b is null or first_day>last_day or last_day-first_day>366 then raise exception 'VALIDATION: intervalo inválido'; end if;
 with cohort as (select * from public.inspections where finished_at>=a and finished_at<b and status='completed' and is_current_result and deleted_at is null),
 totals as (select count(*) as pieces,coalesce(sum(actual_meters),0) meters,count(*) filter(where is_second_quality) second_pieces,
 coalesce(sum(actual_meters) filter(where is_second_quality),0) second_meters,
 coalesce(sum(expected_meters),0) expected from cohort),
 net as (select coalesce(sum(extract(epoch from(s.ended_at-s.started_at))),0) seconds from cohort c join public.inspection_segments s on s.inspection_id=c.id),
 daily as (select (finished_at at time zone 'America/Sao_Paulo')::date as "day",count(*) pieces,sum(actual_meters) meters,
 sum(actual_meters) filter(where is_second_quality) second_meters from cohort group by 1),
 pause_groups as (select p.reason_snapshot reason,sum(extract(epoch from(least(coalesce(p.ended_at,now()),b)-greatest(p.started_at,a)))) seconds
 from public.inspection_pauses p join public.inspections i on i.id=p.inspection_id
 where i.deleted_at is null and p.started_at<least(b,now()) and coalesce(p.ended_at,now())>a group by p.reason_snapshot)
 select to_jsonb(totals)||jsonb_build_object('net_hours',net.seconds/3600,'productivity',totals.meters*3600/nullif(net.seconds,0),
 'trend',coalesce((select jsonb_agg(daily order by "day") from daily),'[]'),
 'pauses',coalesce((select jsonb_agg(pause_groups order by seconds desc) from pause_groups),'[]'))
 into out_data from totals cross join net;
 return out_data;
end $$;

revoke all on function public.stage_import(uuid,jsonb),public.commit_import(uuid,uuid),
public.request_piece_registration(text,uuid,uuid),public.operational_board(text,text,int,int),
public.dashboard_summary(date,date) from public,anon;
grant execute on function public.stage_import(uuid,jsonb),public.commit_import(uuid,uuid),
public.request_piece_registration(text,uuid,uuid),public.operational_board(text,text,int,int),
public.dashboard_summary(date,date) to authenticated;
