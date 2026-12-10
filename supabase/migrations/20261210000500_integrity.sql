create function private.check_intervals() returns trigger language plpgsql security definer set search_path='' as $$
declare inspection uuid; rev public.inspections; running_count int; pause_count int;
begin
 if tg_table_name='inspections' then inspection:=new.id;
 else inspection:=coalesce(new.inspection_id,old.inspection_id); end if;
 select * into rev from public.inspections where id=inspection;
 if not found then return null; end if;
 select count(*) into running_count from public.inspection_segments where inspection_id=inspection and ended_at is null;
 select count(*) into pause_count from public.inspection_pauses where inspection_id=inspection and ended_at is null;
 if running_count<>(case when rev.status='running' then 1 else 0 end)
    or pause_count<>(case when rev.status='paused' then 1 else 0 end)
 then raise exception 'CONFLICT: estado e intervalos incompatíveis'; end if;
 if exists(
   with spans as (
    select started_at,ended_at from public.inspection_segments where inspection_id=inspection
    union all
    select started_at,ended_at from public.inspection_pauses where inspection_id=inspection
   ), ordered as (
    select *,max(coalesce(ended_at,'infinity'::timestamptz)) over(
      order by started_at,coalesce(ended_at,'infinity'::timestamptz) rows between unbounded preceding and 1 preceding
    ) previous_end from spans
   )
   select 1 from ordered where started_at<rev.started_at or started_at<previous_end
     or (rev.finished_at is not null and coalesce(ended_at,'infinity'::timestamptz)>rev.finished_at)
 ) then raise exception 'CONFLICT: intervalos sobrepostos ou fora da revisão'; end if;
 return null;
end $$;
revoke all on function private.check_intervals() from public,anon,authenticated;
create constraint trigger inspection_intervals after insert or update on public.inspections
deferrable initially deferred for each row execute function private.check_intervals();
create constraint trigger work_intervals after insert or update or delete on public.inspection_segments
deferrable initially deferred for each row execute function private.check_intervals();
create constraint trigger pause_intervals after insert or update or delete on public.inspection_pauses
deferrable initially deferred for each row execute function private.check_intervals();

create function public.archive_record(kind text,target uuid,reason text,request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); saved jsonb; before_record jsonb; after_record jsonb;
begin
 saved:=private.reserve(actor,request_id,'archive',jsonb_build_array(kind,target,reason));
 if saved is not null then return saved; end if;
 if nullif(btrim(reason),'') is null then raise exception 'VALIDATION: justificativa obrigatória'; end if;
 case kind
 when 'piece' then
  select to_jsonb(p) into before_record from public.fabric_pieces p where id=target and deleted_at is null for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if exists(select 1 from public.inspections where piece_id=target and deleted_at is null and (status in ('running','paused') or is_current_result))
  then raise exception 'CONFLICT: peça vinculada a revisão aberta ou resultado oficial'; end if;
  update public.fabric_pieces p set deleted_at=now(),deleted_by=actor,updated_at=now() where id=target returning to_jsonb(p) into after_record;
 when 'machine' then
  select to_jsonb(m) into before_record from public.machines m where id=target for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if exists(select 1 from public.inspections where current_machine_id=target and status='running' and deleted_at is null)
  then raise exception 'CONFLICT: revisadeira em uso'; end if;
  update public.machines m set active=false,updated_at=now() where id=target returning to_jsonb(m) into after_record;
 when 'reason' then
  select to_jsonb(r) into before_record from public.pause_reasons r where id=target and code<>'OTHER' for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  update public.pause_reasons r set active=false where id=target returning to_jsonb(r) into after_record;
 when 'pcp' then
  select to_jsonb(r) into before_record from public.pcp_requests r where id=target and status='pending' for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  update public.pcp_requests r set status='cancelled',resolved_at=now(),resolved_by=actor where id=target returning to_jsonb(r) into after_record;
 else raise exception 'VALIDATION: tipo desconhecido';
 end case;
 perform private.audit('archive',kind,target,before_record,after_record,reason);
 return private.receipt(actor,request_id,after_record);
end $$;
revoke all on function public.archive_record(text,uuid,text,uuid) from public,anon;
grant execute on function public.archive_record(text,uuid,text,uuid) to authenticated;
