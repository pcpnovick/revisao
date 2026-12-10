create table private.import_attestations(
 batch uuid not null, sha256 text not null, actor uuid not null references public.profiles(id),
 verified_at timestamptz not null default now(), primary key(batch,sha256)
);
alter table private.import_attestations enable row level security;

create function public.attest_import_file(actor uuid,batch uuid,sha256 text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if sha256 !~ '^[a-f0-9]{64}$' or not exists(select 1 from public.profiles where id=actor and role='admin' and active and not must_change_password)
 or not exists(select 1 from storage.objects where bucket_id='microdata-pdfs' and name=batch::text||'/'||sha256||'.pdf')
 then raise exception 'FORBIDDEN'; end if;
 insert into private.import_attestations values(batch,sha256,actor,now())
 on conflict do nothing;
end $$;
revoke all on function public.attest_import_file(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.attest_import_file(uuid,uuid,text) to service_role;

alter function public.stage_import(uuid,jsonb) set schema private;
revoke all on function private.stage_import(uuid,jsonb) from public,anon,authenticated;
create function public.stage_import(batch uuid,files jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare user_id uuid:=private.require_actor(true); row_json jsonb; previous public.imports;
begin
 select * into previous from public.imports where id=batch;
 if found then
  if previous.created_by=user_id and previous.status='ready' then return batch; end if;
  raise exception 'CONFLICT: lote já utilizado';
 end if;
 if jsonb_typeof(files) is distinct from 'array' or jsonb_array_length(files) not between 1 and 10
 then raise exception 'VALIDATION: limite de arquivos'; end if;
 for row_json in select value from jsonb_array_elements(files) loop
  if not exists(select 1 from private.import_attestations a where a.batch=stage_import.batch and a.actor=user_id and a.sha256=row_json->>'sha256')
  then raise exception 'VALIDATION: validação do original pendente'; end if;
  if exists(select 1 from jsonb_array_elements(row_json->'pieces') p
    where (p#>>'{normalized,pagina_origem}')::int not between 1 and (row_json->>'page_count')::int)
  then raise exception 'VALIDATION: página fora do PDF'; end if;
 end loop;
 return private.stage_import(batch,files);
end $$;
revoke all on function public.stage_import(uuid,jsonb) from public,anon;
grant execute on function public.stage_import(uuid,jsonb) to authenticated;
