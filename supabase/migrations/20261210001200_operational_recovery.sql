create function public.pcp_inbox() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); result jsonb;
begin
 with resolved as (
  select r.id,r.barcode,r.resolved_at
  from public.pcp_requests r
  where r.status='resolved' and exists(select 1 from public.pcp_request_events e where e.request_id=r.id and e.requester_id=actor)
  order by r.resolved_at desc limit 10
 )
 select coalesce(jsonb_agg(to_jsonb(resolved) order by resolved_at desc),'[]') into result from resolved;
 return result;
end $$;
revoke all on function public.pcp_inbox() from public,anon;
grant execute on function public.pcp_inbox() to authenticated;
create trigger board_pcp_changed after insert or update on public.pcp_requests for each statement execute function private.board_changed();

create function public.cancel_staged_import(batch uuid, reason text, request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); receipt jsonb; previous public.imports; changed public.imports;
begin
 receipt:=private.reserve(actor,request_id,'cancel_import',jsonb_build_array(batch,reason));
 if receipt is not null then return receipt; end if;
 if nullif(btrim(reason),'') is null then raise exception 'VALIDATION: informe a justificativa'; end if;
 select * into previous from public.imports where id=batch for update;
 if not found then raise exception 'NOT_FOUND'; end if;
 if previous.status not in ('draft','validating','ready','failed') then raise exception 'CONFLICT: o lote não pode ser cancelado'; end if;
 update public.imports i set status='cancelled' where i.id=batch returning * into changed;
 perform private.audit('cancel','import',batch,to_jsonb(previous),to_jsonb(changed),reason);
 return private.receipt(actor,request_id,to_jsonb(changed));
end $$;
revoke all on function public.cancel_staged_import(uuid,text,uuid) from public,anon;
grant execute on function public.cancel_staged_import(uuid,text,uuid) to authenticated;

create function public.ready_imports() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); response jsonb;
begin
 with batches as (
  select i.id,i.created_at,(select count(*) from public.import_files f where f.import_id=i.id) files
  from public.imports i where i.created_by=actor and i.status='ready' order by i.created_at desc limit 10
 )
 select coalesce(jsonb_agg(to_jsonb(batches) order by created_at desc),'[]') into response from batches;
 return response;
end $$;
revoke all on function public.ready_imports() from public,anon;
grant execute on function public.ready_imports() to authenticated;
