create function public.inspection_timeline(target uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); response jsonb;
begin
 if not exists(select 1 from public.inspections where id=target and deleted_at is null) then raise exception 'NOT_FOUND'; end if;
 with intervals as (
  select 'work'::text kind,started_at,ended_at,reviewer_id,machine_id,null::uuid reason_id,null::text details,null::text reason_snapshot
  from public.inspection_segments where inspection_id=target
  union all
  select 'pause',started_at,ended_at,started_by,machine_id,reason_id,details,reason_snapshot
  from public.inspection_pauses where inspection_id=target
 )
 select coalesce(jsonb_agg(to_jsonb(intervals) order by started_at,ended_at),'[]') into response from intervals;
 return response;
end $$;

create function public.correct_inspection_timing(target uuid,expected_version timestamptz,reason text,timeline jsonb,request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); receipt jsonb; previous public.inspections; item jsonb; changed public.inspections;
 piece uuid; start_at timestamptz; end_at timestamptz; first_start timestamptz; last_end timestamptz;
 reviewer uuid; machine uuid; pause_code public.pause_reasons; resulting_reviewer uuid; resulting_machine uuid; before_intervals jsonb; ordinal int:=-1;
begin
 receipt:=private.reserve(actor,request_id,'correct_timing',jsonb_build_array(target,expected_version,reason,timeline));
 if receipt is not null then return receipt; end if;
 if nullif(btrim(reason),'') is null or jsonb_typeof(timeline) is distinct from 'array'
  or jsonb_array_length(timeline) not between 1 and 1000 or timeline->0->>'kind' is distinct from 'work' or timeline->(-1)->>'kind' is distinct from 'work'
 then raise exception 'VALIDATION: sequência de trabalho e justificativa necessárias'; end if;
 select piece_id into piece from public.inspections where id=target and deleted_at is null;
 if not found then raise exception 'NOT_FOUND'; end if;
 perform 1 from public.fabric_pieces where id=piece for update;
 select * into previous from public.inspections where id=target and deleted_at is null for update;
 if not found or previous.status<>'completed' or previous.updated_at is distinct from expected_version
 then raise exception 'CONFLICT: revisão alterada ou fora do estado concluído'; end if;
 perform pg_advisory_xact_lock(61210011);
 perform 1 from public.profiles p where exists(select 1 from jsonb_array_elements(timeline) j where (j->>'reviewer_id')::uuid=p.id) order by p.id for update;
 perform 1 from public.machines m where exists(select 1 from jsonb_array_elements(timeline) j where (j->>'machine_id')::uuid=m.id) order by m.id for update;
 before_intervals:=public.inspection_timeline(target);
 -- Retire a contribuição anterior antes de substituir os intervalos.
 update public.inspections set is_current_result=false where id=target and is_current_result;
 delete from public.inspection_segments where inspection_id=target;
 delete from public.inspection_pauses where inspection_id=target;
 for item in select value from jsonb_array_elements(timeline) loop
  ordinal:=ordinal+1;
  start_at:=(item->>'started_at')::timestamptz;end_at:=(item->>'ended_at')::timestamptz;
  reviewer:=(item->>'reviewer_id')::uuid;machine:=(item->>'machine_id')::uuid;
  if start_at is null or end_at is null or end_at<=start_at or end_at>clock_timestamp()
   or (last_end is not null and start_at<>last_end) or machine is null or reviewer is null
  then raise exception 'VALIDATION: intervalos contínuos, positivos e com recursos são obrigatórios'; end if;
  first_start:=coalesce(first_start,start_at);
  last_end:=end_at;
  case item->>'kind'
  when 'work' then
   if exists(select 1 from public.inspection_segments s join public.inspections i on i.id=s.inspection_id
    where s.inspection_id<>target and i.deleted_at is null and (s.reviewer_id=reviewer or s.machine_id=machine)
    and s.started_at<end_at and coalesce(s.ended_at,'infinity')>start_at)
   then raise exception 'CONFLICT: revisadeira ou revisor já ocupado nesse intervalo'; end if;
   insert into public.inspection_segments(inspection_id,reviewer_id,machine_id,started_at,ended_at)
   values(target,reviewer,machine,start_at,end_at);
   resulting_reviewer:=reviewer;resulting_machine:=machine;
  when 'pause' then
   select * into pause_code from public.pause_reasons where id=(item->>'reason_id')::uuid;
   if not found or (pause_code.requires_details and nullif(btrim(item->>'details'),'') is null)
   then raise exception 'VALIDATION: motivo ou detalhe de pausa inválido'; end if;
   insert into public.inspection_pauses(inspection_id,reason_id,reason_snapshot,details,started_by,ended_by,machine_id,started_at,ended_at)
   values(target,pause_code.id,coalesce(case when before_intervals->ordinal->>'reason_id'=pause_code.id::text then before_intervals->ordinal->>'reason_snapshot' end,pause_code.name),
    nullif(btrim(item->>'details'),''),reviewer,actor,machine,start_at,end_at);
  else raise exception 'VALIDATION: tipo de intervalo inválido';
  end case;
 end loop;
 update public.inspections i set started_at=first_start,finished_at=last_end,current_reviewer_id=resulting_reviewer,
  current_machine_id=resulting_machine,is_current_result=previous.is_current_result,updated_at=clock_timestamp()
 where i.id=target returning * into changed;
 perform private.audit('correct_timing','inspection',target,jsonb_build_object('inspection',to_jsonb(previous),'timeline',before_intervals),
 jsonb_build_object('inspection',to_jsonb(changed),'timeline',public.inspection_timeline(target)),reason);
 return private.receipt(actor,request_id,to_jsonb(changed));
end $$;
create index inspection_segment_machine_time_idx on public.inspection_segments(machine_id,started_at);
create index inspection_segment_reviewer_time_idx on public.inspection_segments(reviewer_id,started_at);
revoke all on function public.inspection_timeline(uuid),public.correct_inspection_timing(uuid,timestamptz,text,jsonb,uuid) from public,anon;
grant execute on function public.inspection_timeline(uuid),public.correct_inspection_timing(uuid,timestamptz,text,jsonb,uuid) to authenticated;
