create or replace function public.list_orphan_pdfs() returns table(path text,created_at timestamptz,pending boolean)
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
 ) candidates where not exists(select from private.integration_receipts r where r.event_id=split_part(candidates.name,'/',1)::uuid and candidates.name=r.event_id::text||'/'||r.pdf_hash||'.pdf') order by candidates.retry desc,candidates.added,candidates.name limit 50;
end $$;

create or replace function public.claim_orphan_pdf(object_name text) returns boolean language plpgsql security definer set search_path='' as $$
declare who uuid:=private.require_actor(true);
begin
 if object_name is null or object_name !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{64}\.pdf$' then return false; end if;
 perform private.lock_pdf_batch(split_part(object_name,'/',1)::uuid);
 if exists(select from private.integration_receipts r where r.event_id=split_part(object_name,'/',1)::uuid and object_name=r.event_id::text||'/'||r.pdf_hash||'.pdf') then return false; end if;
 if exists(select 1 from public.import_files f where f.storage_path=object_name) then return false; end if;
 if exists(select 1 from private.pdf_cleanup c where c.path=object_name) then
  return exists(select 1 from private.pdf_cleanup c where c.path=object_name and c.removed_at is null);
 end if;
 if not exists(select 1 from storage.objects o where o.bucket_id='microdata-pdfs' and o.name=object_name and o.created_at<=now()-interval '7 days') then return false; end if;
 insert into private.pdf_cleanup(path,actor) values(object_name,who);
 perform private.audit('claim_orphan','storage',null,null,jsonb_build_object('path',object_name),'Limpeza administrativa de PDF órfão');
 return true;
end $$;
