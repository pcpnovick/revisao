alter table private.import_attestations add column extraction jsonb;
alter table public.imports add column extraction_verified boolean not null default false;
drop function public.attest_import_file(uuid,uuid,text);
create table private.pdf_cleanup (
 path text primary key, actor uuid not null references public.profiles(id),
 claimed_at timestamptz not null default now(), removed_at timestamptz
);
alter table private.pdf_cleanup enable row level security;
create index import_files_storage_path_idx on public.import_files(storage_path);

create function private.lock_pdf_batch(batch uuid) returns void language sql set search_path='' as $$
 select pg_advisory_xact_lock(hashtextextended(batch::text,617))
$$;
revoke all on function private.lock_pdf_batch(uuid) from public,anon,authenticated;

create function private.can_upload_pdf(object_name text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if private.active_role() is distinct from 'admin' or
 object_name !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{64}\.pdf$' then return false; end if;
 perform private.lock_pdf_batch(split_part(object_name,'/',1)::uuid);
 return not exists(select 1 from private.pdf_cleanup c where c.path=object_name);
end $$;
revoke all on function private.can_upload_pdf(text) from public,anon;
grant execute on function private.can_upload_pdf(text) to authenticated;
drop policy microdata_upload on storage.objects;
create policy microdata_upload on storage.objects for insert to authenticated
with check(bucket_id='microdata-pdfs' and private.can_upload_pdf(name));

create function public.attest_import_file(actor uuid,batch uuid,sha256 text,extraction jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare object_name text:=batch::text||'/'||sha256||'.pdf';
begin
 perform private.lock_pdf_batch(batch);
 if sha256 is null or sha256 !~ '^[a-f0-9]{64}$'
 or not exists(select 1 from public.profiles where id=actor and role='admin' and active and not must_change_password)
 or not exists(select 1 from storage.objects where bucket_id='microdata-pdfs' and name=object_name)
 or exists(select 1 from private.pdf_cleanup c where c.path=object_name)
 then raise exception 'FORBIDDEN'; end if;
 if jsonb_typeof(extraction->'pieces') is distinct from 'array' or jsonb_array_length(extraction->'pieces') not between 1 and 1000
 or coalesce((extraction->>'page_count')::int,0) not between 1 and 100
 then raise exception 'VALIDATION: extração inválida'; end if;
 insert into private.import_attestations as a(batch,sha256,actor,extraction) values(batch,sha256,actor,extraction)
 on conflict on constraint import_attestations_pkey do update set extraction=excluded.extraction,verified_at=now() where a.actor=excluded.actor;
 if not found then raise exception 'FORBIDDEN'; end if;
end $$;
revoke all on function public.attest_import_file(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.attest_import_file(uuid,uuid,text,jsonb) to service_role;

create or replace function public.stage_import(batch uuid,files jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare who uuid:=private.require_actor(true); f jsonb; source jsonb; row_pdf jsonb; submitted jsonb; original jsonb; revised jsonb;
 page_no_json jsonb; block_no_json jsonb; staged jsonb:='[]'; rows_json jsonb; why text; previous public.imports;
 editable text[]:=array['codigo_barras','tear','artigo','situacao_microdata','cor','batidas','descricao_artigo','descricao_cor','metragem_prevista','rolo_urdume','item','numero_peca','ligamento_tear','pedido','cliente','descricao_completa'];
begin
 perform private.lock_pdf_batch(batch);
 select * into previous from public.imports where id=batch;
 if found then
  if previous.created_by=who and previous.status='ready' then return batch; end if;
  raise exception 'CONFLICT: lote já utilizado';
 end if;
 if jsonb_typeof(files) is distinct from 'array' or jsonb_array_length(files) not between 1 and 10
 then raise exception 'VALIDATION: limite de arquivos'; end if;
 if (select count(distinct value->>'sha256') from jsonb_array_elements(files))<>jsonb_array_length(files)
 then raise exception 'VALIDATION: arquivos duplicados no lote'; end if;
 for f in select value from jsonb_array_elements(files) loop
  if jsonb_typeof(f->'name') is distinct from 'string' or length(btrim(f->>'name')) not between 1 and 250 then raise exception 'VALIDATION: nome inválido'; end if;
  select a.extraction into source from private.import_attestations a
  where a.batch=stage_import.batch and a.actor=who and a.sha256=f->>'sha256';
  if source is null or exists(select 1 from private.pdf_cleanup c where c.path=batch::text||'/'||(f->>'sha256')||'.pdf')
  then raise exception 'VALIDATION: validação do original pendente'; end if;
  if source->'page_count' is distinct from f->'page_count' or jsonb_typeof(f->'pieces') is distinct from 'array'
  or jsonb_array_length(source->'pieces')<>jsonb_array_length(f->'pieces') then raise exception 'VALIDATION: fichas divergem do original'; end if;
  rows_json:='[]';
  for row_pdf in select value from jsonb_array_elements(source->'pieces') loop
   original:=jsonb_set(row_pdf->'normalized','{arquivo_origem}',to_jsonb(f->>'name'));
   page_no_json:=original->'pagina_origem'; block_no_json:=original->'posicao_na_pagina';
   select value into strict submitted from jsonb_array_elements(f->'pieces')
   where value#>'{normalized,pagina_origem}'=page_no_json and value#>'{normalized,posicao_na_pagina}'=block_no_json;
   revised:=submitted->'normalized';
   why:=nullif(btrim(submitted->>'correctionReason'),'');
   if revised is distinct from original then
    if why is null or length(why)>500 or (revised-editable) is distinct from (original-editable)
      or exists(select 1 from unnest(editable) as k where not (revised?k))
      or exists(select 1 from unnest(editable) as k where jsonb_typeof(revised->k) not in
         (case when k in ('batidas','metragem_prevista') then 'number' else 'string' end,'null'))
      or (original->>'codigo_barras' ~ '^[0-9]{15}$' and revised->>'codigo_barras' is distinct from original->>'codigo_barras')
    then raise exception 'VALIDATION: correção da extração sem justificativa ou fora dos campos permitidos'; end if;
    row_pdf:=row_pdf||jsonb_build_object('normalized',revised,
      'issues',(select coalesce(jsonb_agg(issue),'[]') from jsonb_array_elements(row_pdf->'issues') issue
       where issue->>'severity'<>'error' or revised->(issue->>'field') is not distinct from original->(issue->>'field')));
    perform private.audit('correct_extraction','import',batch,original,revised,why);
   else
    row_pdf:=row_pdf||jsonb_build_object('normalized',original);
   end if;
   rows_json:=rows_json||jsonb_build_array(row_pdf||jsonb_build_object('selected',(submitted->>'selected')::boolean));
  end loop;
  staged:=staged||jsonb_build_array(jsonb_build_object('name',f->>'name','sha256',f->>'sha256','page_count',source->'page_count','pieces',rows_json));
 end loop;
 perform private.stage_import(batch,staged);
 update public.imports set extraction_verified=true where id=batch;
 return batch;
exception when no_data_found or too_many_rows then raise exception 'VALIDATION: posição da ficha diverge do original';
end $$;

alter function public.commit_import(uuid,uuid) set schema private;
revoke all on function private.commit_import(uuid,uuid) from public,anon,authenticated;
create function public.commit_import(batch uuid,request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform private.require_actor(true);
 if exists(select 1 from public.imports b where b.id=batch and b.status='ready' and not b.extraction_verified)
 then raise exception 'VALIDATION: este lote anterior precisa ser importado novamente'; end if;
 return private.commit_import(batch,request_id);
end $$;
revoke all on function public.commit_import(uuid,uuid) from public,anon;
grant execute on function public.commit_import(uuid,uuid) to authenticated;

create function public.list_orphan_pdfs() returns table(path text,created_at timestamptz,pending boolean)
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.require_actor(true);
 return query
 select candidates.name,candidates.added,candidates.retry from (
  select o.name,o.created_at added,false retry from storage.objects o
  where o.bucket_id='microdata-pdfs' and o.created_at<=now()-interval '7 days'
  and o.name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{64}\.pdf$'
  and not exists(select 1 from public.import_files f where f.storage_path=o.name)
  and not exists(select 1 from private.pdf_cleanup c where c.path=o.name)
  union all select c.path,c.claimed_at,true from private.pdf_cleanup c where c.removed_at is null
 ) candidates order by candidates.retry desc,candidates.added,candidates.name limit 50;
end $$;
create function public.claim_orphan_pdf(object_name text) returns boolean language plpgsql security definer set search_path='' as $$
declare who uuid:=private.require_actor(true);
begin
 if object_name is null or object_name !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{64}\.pdf$' then return false; end if;
 perform private.lock_pdf_batch(split_part(object_name,'/',1)::uuid);
 if exists(select 1 from public.import_files f where f.storage_path=object_name) then return false; end if;
 if exists(select 1 from private.pdf_cleanup c where c.path=object_name) then
  return exists(select 1 from private.pdf_cleanup c where c.path=object_name and c.removed_at is null);
 end if;
 if not exists(select 1 from storage.objects o where o.bucket_id='microdata-pdfs' and o.name=object_name and o.created_at<=now()-interval '7 days') then return false; end if;
 insert into private.pdf_cleanup(path,actor) values(object_name,who);
 perform private.audit('claim_orphan','storage',null,null,jsonb_build_object('path',object_name),'Limpeza administrativa de PDF órfão');
 return true;
end $$;
create function public.finish_orphan_pdf(object_name text) returns boolean language plpgsql security definer set search_path='' as $$
declare who uuid;
begin
 if exists(select 1 from storage.objects where bucket_id='microdata-pdfs' and name=object_name) then return false; end if;
 update private.pdf_cleanup set removed_at=now() where path=object_name and removed_at is null returning actor into who;
 if found then
  insert into public.audit_logs(actor_id,action,entity_type,after_data) values(who,'remove_orphan','storage',jsonb_build_object('path',object_name));
 end if;
 return exists(select 1 from private.pdf_cleanup where path=object_name and removed_at is not null);
end $$;
revoke all on function public.list_orphan_pdfs(),public.claim_orphan_pdf(text),public.finish_orphan_pdf(text) from public,anon,authenticated;
grant execute on function public.list_orphan_pdfs(),public.claim_orphan_pdf(text) to authenticated;
grant execute on function public.finish_orphan_pdf(text) to service_role;
