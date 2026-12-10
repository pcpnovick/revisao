create function public.edit_reference(kind text,target uuid,patch jsonb,reason text,request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); receipt jsonb; old_record jsonb; new_record jsonb;
 name_value text:=nullif(btrim(patch->>'name'),''); enabled boolean:=(patch->>'active')::boolean;
 detail_required boolean:=(patch->>'requires_details')::boolean;
begin
 receipt:=private.reserve(actor,request_id,'edit_reference',jsonb_build_array(kind,target,patch,reason));
 if receipt is not null then return receipt; end if;
 if name_value is null or length(name_value)>100 or jsonb_typeof(patch->'active') is distinct from 'boolean'
 or nullif(btrim(reason),'') is null then raise exception 'VALIDATION: cadastro inválido'; end if;
 case kind
 when 'machine' then
  select to_jsonb(m) into old_record from public.machines m where id=target for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not enabled and exists(select 1 from public.inspections where current_machine_id=target and status='running' and deleted_at is null)
  then raise exception 'CONFLICT: revisadeira em uso'; end if;
  update public.machines m set name=name_value,location=nullif(btrim(patch->>'location'),''),
   description=nullif(btrim(patch->>'description'),''),active=enabled,updated_at=now() where id=target returning to_jsonb(m) into new_record;
 when 'reason' then
  select to_jsonb(r) into old_record from public.pause_reasons r where id=target for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if detail_required is null or (old_record->>'code'='OTHER' and (not enabled or not detail_required))
  then raise exception 'VALIDATION: Outros precisa estar ativo e exigir detalhes'; end if;
  update public.pause_reasons r set name=name_value,active=enabled,requires_details=detail_required where id=target returning to_jsonb(r) into new_record;
 else raise exception 'VALIDATION: cadastro desconhecido';
 end case;
 perform private.audit('edit',kind,target,old_record,new_record,reason);
 return private.receipt(actor,request_id,new_record);
end $$;
revoke all on function public.edit_reference(text,uuid,jsonb,text,uuid) from public,anon;
grant execute on function public.edit_reference(text,uuid,jsonb,text,uuid) to authenticated;
