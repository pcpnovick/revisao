create function private.active_role() returns public.app_role language sql stable security definer set search_path='' as $$
 select role from public.profiles where id=auth.uid() and active and not must_change_password
$$;
revoke all on schema private from public,anon;
grant usage on schema private to authenticated;
revoke all on function private.active_role() from public,anon;
grant execute on function private.active_role() to authenticated;
alter table private.operation_keys enable row level security;
do $$
declare t text;
begin
 foreach t in array array['profiles','machines','pause_reasons','imports','import_files','import_items','production_orders','fabric_pieces','piece_yarns','inspections','inspection_segments','inspection_pauses','pcp_requests','pcp_request_events','audit_logs','app_settings'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('grant select on public.%I to authenticated',t);
  execute format('create policy admin_read on public.%I for select to authenticated using ((select private.active_role()) = ''admin'')',t);
 end loop;
end $$;
create policy own_profile on public.profiles for select to authenticated using (id=(select auth.uid()));
create policy operational_machines on public.machines for select to authenticated using (active and (select private.active_role()) is not null);
create policy operational_reasons on public.pause_reasons for select to authenticated using (active and (select private.active_role()) is not null);
create policy operational_settings on public.app_settings for select to authenticated using ((select private.active_role()) is not null);
create policy own_inspections on public.inspections for select to authenticated using (
 deleted_at is null and (select private.active_role()) is not null and
 ((select auth.uid()) in (started_by,current_reviewer_id,finished_by)
 or exists(select 1 from public.inspection_segments s where s.inspection_id=inspections.id and s.reviewer_id=(select auth.uid()))));
create policy own_segments on public.inspection_segments for select to authenticated using ((select private.active_role()) is not null and reviewer_id=(select auth.uid()));
create policy own_pcp on public.pcp_requests for select to authenticated using ((select private.active_role()) is not null and exists (
 select 1 from public.pcp_request_events e where e.request_id=pcp_requests.id and e.requester_id=(select auth.uid())));
create policy own_pcp_events on public.pcp_request_events for select to authenticated using ((select private.active_role()) is not null and requester_id=(select auth.uid()));

create table private.reinspection_grants (
 piece_id uuid primary key references public.fabric_pieces(id), granted_by uuid not null references public.profiles(id),
 reason text not null, granted_at timestamptz not null default now()
);
alter table private.reinspection_grants enable row level security;
create index pcp_events_requester_idx on public.pcp_request_events(requester_id,request_id);
create index segments_reviewer_idx on public.inspection_segments(reviewer_id,inspection_id);
create index inspections_reviewer_idx on public.inspections(current_reviewer_id,finished_at);
create index pieces_article_idx on public.fabric_pieces(artigo);
create index pieces_tear_idx on public.fabric_pieces(tear);
create index pieces_order_idx on public.fabric_pieces(pedido);
insert into public.app_settings(key,value) values ('concluded_days','30'),('variance_percent','10'),('long_running_hours','12'),('long_paused_hours','24');

create function private.require_actor(admin_only boolean default false) returns uuid language plpgsql stable security definer set search_path='' as $$
declare who public.app_role := private.active_role();
begin
 if who is null or (admin_only and who <> 'admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return auth.uid();
end $$;
create function private.audit(action text, entity text, id uuid, before_data jsonb, after_data jsonb, reason text default null)
returns void language sql security definer set search_path='' as $$
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data,reason)
 values(auth.uid(),action,entity,id,before_data,after_data,reason)
$$;
create function private.reserve(actor uuid, request uuid, operation text, payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved private.operation_keys;
begin
 if request is null then raise exception 'VALIDATION: request_id obrigatório'; end if;
 insert into private.operation_keys values(actor,request,operation,md5(payload::text),null,now())
 on conflict do nothing;
 select * into saved from private.operation_keys k where k.actor_id=actor and k.request_id=request for update;
 if saved.operation<>operation or saved.payload_hash<>md5(payload::text) then raise exception 'CONFLICT: identificador reutilizado'; end if;
 return saved.result;
end $$;
create function private.receipt(actor uuid, request uuid, response jsonb) returns jsonb language sql security definer set search_path='' as $$
 update private.operation_keys set result=response where actor_id=actor and request_id=request returning result
$$;
create function public.find_piece_by_barcode(code text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.fabric_pieces; i public.inspections; who uuid:=private.require_actor();
begin
 select * into p from public.fabric_pieces where codigo_barras=btrim(code,E' \t\r\n') and deleted_at is null;
 if not found then return jsonb_build_object('found',false,'server_time',now()); end if;
 select * into i from public.inspections where piece_id=p.id and deleted_at is null and (status in ('running','paused') or is_current_result) order by is_current_result limit 1;
 return jsonb_build_object('found',true,'piece',to_jsonb(p)-'source_item_id','server_time',now(),
 'status',coalesce(i.status::text,'waiting'),'reinspection',exists(select 1 from private.reinspection_grants g where g.piece_id=p.id),
 'inspection',case when i.id is not null and (i.current_reviewer_id=who or private.active_role()='admin' or i.status='paused')
 then jsonb_build_object('id',i.id,'started_at',i.started_at,'actual_meters',i.actual_meters,'quality',i.is_second_quality,
 'reviewer_id',i.current_reviewer_id,'machine_id',i.current_machine_id,'pause_reason',(select reason_snapshot from public.inspection_pauses where inspection_id=i.id and ended_at is null)) end);
end $$;

create function public.inspection_action(operation text, target uuid, data jsonb, request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(operation in ('cancel','authorize','correct','delete')); admin boolean:=private.active_role()='admin';
 prior jsonb; p public.fabric_pieces; old public.inspections; current_record public.inspections;
 reason public.pause_reasons; open_pause public.inspection_pauses; machine uuid; meters numeric;
 quality boolean; note text; explanation text:=nullif(btrim(data->>'reason'),''); stamp timestamptz; piece uuid; response jsonb;
begin
 prior:=private.reserve(actor,request_id,operation,jsonb_build_object('target',target,'data',data));
 if prior is not null then return prior; end if;
 if operation in ('start','authorize') then piece:=target;
 else select piece_id into piece from public.inspections where id=target and deleted_at is null;
 end if;
 select * into p from public.fabric_pieces where id=piece and deleted_at is null for update;
 if not found then raise exception 'NOT_FOUND'; end if;
 if operation not in ('start','authorize') then
  select * into old from public.inspections where id=target and deleted_at is null for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not admin and old.current_reviewer_id<>actor and operation<>'resume' then raise exception 'FORBIDDEN'; end if;
 end if;
 if operation in ('start','resume') then
  machine:=(data->>'machine_id')::uuid;
  perform 1 from public.profiles where id=actor and active and not must_change_password for update;
  if not found then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.machines where id=machine and active for update;
  if not found or data->'machine_confirmed' is distinct from 'true'::jsonb then raise exception 'VALIDATION: confirme a revisadeira ativa'; end if;
  if exists(select 1 from public.inspections where status='running' and deleted_at is null and current_reviewer_id=actor) then raise exception 'REVIEWER_BUSY'; end if;
  if exists(select 1 from public.inspections where status='running' and deleted_at is null and current_machine_id=machine) then raise exception 'MACHINE_BUSY'; end if;
 end if;
 stamp:=clock_timestamp();
 case operation
 when 'start' then
  if exists(select 1 from public.inspections where piece_id=p.id and status in ('running','paused') and deleted_at is null) then raise exception 'CONFLICT: peça em aberto'; end if;
  if exists(select 1 from public.inspections where piece_id=p.id and is_current_result and deleted_at is null) then
   delete from private.reinspection_grants where piece_id=p.id;
   if not found then raise exception 'ALREADY_COMPLETED'; end if;
  end if;
  insert into public.inspections(piece_id,started_by,current_reviewer_id,current_machine_id,status,started_at,expected_meters,piece_snapshot)
  values (p.id,actor,actor,machine,'running',stamp,p.metragem_prevista,to_jsonb(p)) returning * into current_record;
  insert into public.inspection_segments(inspection_id,reviewer_id,machine_id,started_at) values(current_record.id,actor,machine,stamp);
 when 'authorize' then
  if explanation is null then raise exception 'VALIDATION: justificativa obrigatória'; end if;
  if not exists(select 1 from public.inspections where piece_id=p.id and is_current_result and deleted_at is null) then raise exception 'CONFLICT: sem resultado oficial'; end if;
  insert into private.reinspection_grants(piece_id,granted_by,reason) values(p.id,actor,explanation)
  on conflict (piece_id) do update set granted_by=excluded.granted_by,reason=excluded.reason,granted_at=now();
 when 'pause' then
  if old.status<>'running' then raise exception 'CONFLICT: revisão fora de execução'; end if;
  select * into reason from public.pause_reasons where id=(data->>'reason_id')::uuid and active;
  note:=nullif(btrim(data->>'details'),'');
  if not found or (reason.requires_details and note is null) then raise exception 'VALIDATION: informe motivo e detalhes'; end if;
  update public.inspection_segments set ended_at=stamp where inspection_id=target and ended_at is null;
  insert into public.inspection_pauses(inspection_id,reason_id,reason_snapshot,details,started_by,machine_id,started_at)
  values(target,reason.id,reason.name,note,actor,old.current_machine_id,stamp);
  update public.inspections set status='paused',updated_at=stamp where id=target returning * into current_record;
 when 'resume' then
  if old.status<>'paused' then raise exception 'CONFLICT: revisão fora de pausa'; end if;
  select * into open_pause from public.inspection_pauses where inspection_id=target and ended_at is null;
  select * into reason from public.pause_reasons where id=open_pause.reason_id;
  if actor<>old.current_reviewer_id and (explanation is null or (not admin and reason.code<>'SHIFT_END')) then raise exception 'FORBIDDEN: transferência exige autorização e justificativa'; end if;
  update public.inspection_pauses set ended_at=stamp,ended_by=actor where id=open_pause.id;
  insert into public.inspection_segments(inspection_id,reviewer_id,machine_id,started_at) values(target,actor,machine,stamp);
  update public.inspections set status='running',current_reviewer_id=actor,current_machine_id=machine,updated_at=stamp where id=target returning * into current_record;
 when 'finish','correct' then
  if operation='finish' and old.status<>'running' then raise exception 'CONFLICT: retome antes de finalizar'; end if;
  if operation='correct' and (old.status<>'completed' or explanation is null or old.updated_at is distinct from (data->>'expected_version')::timestamptz) then raise exception 'CONFLICT: registro alterado ou correção inválida'; end if;
  if jsonb_typeof(data->'quality') is distinct from 'boolean' or jsonb_typeof(data->'actual_meters') is distinct from 'number' then raise exception 'VALIDATION: informe metragem e classificação'; end if;
  meters:=(data->>'actual_meters')::numeric;
  quality:=(data->>'quality')::boolean;
  note:=nullif(btrim(data->>'quality_reason'),'');
  if meters<=0 or meters>=1e11 or scale(meters)>3 or (quality and note is null) then raise exception 'VALIDATION: metragem ou qualidade inválida'; end if;
  if operation='finish' then
   update public.inspection_segments set ended_at=stamp where inspection_id=target and ended_at is null;
   update public.inspections set is_current_result=false,updated_at=stamp where piece_id=p.id and is_current_result and id<>target and deleted_at is null;
  end if;
  update public.inspections set status='completed',updated_at=stamp,actual_meters=meters,is_second_quality=quality,
   second_quality_reason=case when quality then note end,observations=nullif(btrim(data->>'observations'),''),
   finished_by=case when operation='finish' then actor else old.finished_by end,
   finished_at=case when operation='finish' then stamp else old.finished_at end,
   is_current_result=operation='finish' or old.is_current_result where id=target returning * into current_record;
 when 'cancel','delete' then
  if explanation is null then raise exception 'VALIDATION: justificativa obrigatória'; end if;
  if operation='cancel' and old.status not in ('running','paused') then raise exception 'CONFLICT: revisão encerrada'; end if;
  update public.inspection_segments set ended_at=stamp where inspection_id=target and ended_at is null;
  update public.inspection_pauses set ended_at=stamp,ended_by=actor where inspection_id=target and ended_at is null;
  update public.inspections set status=case when status in ('running','paused') then 'cancelled'::public.inspection_status else status end,
   finished_at=coalesce(finished_at,stamp),finished_by=coalesce(finished_by,actor), updated_at=stamp,is_current_result=false,
   deleted_at=case when operation='delete' then stamp end,deleted_by=case when operation='delete' then actor end
  where id=target returning * into current_record;
 else raise exception 'VALIDATION: operação desconhecida';
 end case;
 perform private.audit(operation,case when operation='authorize' then 'piece' else 'inspection' end,coalesce(current_record.id,p.id),to_jsonb(old),to_jsonb(current_record),explanation);
 response:=jsonb_build_object('inspection',to_jsonb(current_record),'server_time',stamp);
 return private.receipt(actor,request_id,response);
end $$;
revoke execute on all functions in schema private from public,anon,authenticated;
grant execute on function private.active_role() to authenticated;
revoke all on function public.inspection_action(text,uuid,jsonb,uuid), public.find_piece_by_barcode(text) from public,anon;
grant execute on function public.inspection_action(text,uuid,jsonb,uuid), public.find_piece_by_barcode(text) to authenticated;
