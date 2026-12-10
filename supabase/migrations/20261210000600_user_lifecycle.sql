create table private.user_admin_limits (
 actor uuid not null, minute timestamptz not null, calls int not null,
 primary key(actor,minute)
);
alter table private.user_admin_limits enable row level security;
create table private.password_resets (target uuid primary key references public.profiles(id), started_at timestamptz not null default now());
alter table private.password_resets enable row level security;

-- This entry point is used only by the service after validating the operator token.
create function public.manage_profile(actor uuid, target uuid, operation text, patch jsonb, reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare previous public.profiles; updated public.profiles; count_calls int; is_admin boolean; keep_session uuid;
begin
 perform pg_advisory_xact_lock(61210006);
 select role='admin' and not must_change_password into is_admin from public.profiles where id=actor and active;
 if not found or (operation<>'complete' and is_admin is not true)
 or (operation='complete' and actor is distinct from target) then raise exception 'FORBIDDEN'; end if;
 select * into previous from public.profiles where id=target for update;
 if not found then raise exception 'NOT_FOUND'; end if;
 if operation in ('edit','reset') and nullif(btrim(reason),'') is null then raise exception 'VALIDATION: informe a justificativa'; end if;
 case operation
 when 'edit' then
  if jsonb_typeof(patch->'active') is distinct from 'boolean' or nullif(btrim(patch->>'full_name'),'') is null
     or length(patch->>'full_name')>120 or coalesce(patch->>'role','') not in ('admin','revisor')
  then raise exception 'VALIDATION: dados do perfil inválidos'; end if;
  if previous.active and previous.role='admin' and ((patch->>'active')::boolean is false or patch->>'role'<>'admin')
   and not exists(select 1 from public.profiles where id<>target and active and role='admin')
  then raise exception 'CONFLICT: último administrador ativo'; end if;
  if (patch->>'active')::boolean is false and exists(select 1 from public.inspections where current_reviewer_id=target and status in ('running','paused') and deleted_at is null)
  then raise exception 'CONFLICT: transfira ou encerre as revisões em aberto'; end if;
  update public.profiles set active=(patch->>'active')::boolean,role=(patch->>'role')::public.app_role,
    full_name=btrim(patch->>'full_name'),updated_at=now() where id=target returning * into updated;
  if not updated.active or previous.role<>updated.role then delete from auth.sessions where user_id=target; end if;
 when 'reset' then
  if not previous.active then raise exception 'FORBIDDEN: conta inativa'; end if;
  insert into private.password_resets(target) values(manage_profile.target)
   on conflict on constraint password_resets_pkey do update set started_at=now();
  update public.profiles set must_change_password=true,updated_at=now() where id=target returning * into updated;
  delete from auth.sessions where user_id=target;
 when 'reset_done' then
  delete from private.password_resets r where r.target=manage_profile.target;
  if not found then raise exception 'CONFLICT: redefinição não iniciada'; end if;
  delete from auth.sessions where user_id=target;
  updated:=previous;
 when 'complete' then
  keep_session:=(patch->>'session_id')::uuid;
  if not previous.must_change_password or keep_session is null
    or exists(select 1 from private.password_resets r where r.target=manage_profile.target)
    or not exists(select 1 from auth.sessions where id=keep_session and user_id=target)
  then raise exception 'CONFLICT: troca indisponível para a sessão'; end if;
  update public.profiles set must_change_password=false,updated_at=now() where id=target returning * into updated;
  delete from auth.sessions where user_id=target and id<>keep_session;
 else raise exception 'VALIDATION: ação desconhecida';
 end case;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data,reason)
 values(actor,operation,'profile',target,to_jsonb(previous),to_jsonb(updated),reason);
 return to_jsonb(updated);
end $$;

create function public.reserve_user_action(actor uuid) returns boolean
language sql security definer set search_path='' as $$
 insert into private.user_admin_limits as limits(actor,minute,calls)
 select p.id,date_trunc('minute',now()),1 from public.profiles p where p.id=actor and p.active
 on conflict(actor,minute) do update set calls=limits.calls+1
 where limits.calls<8 returning true
$$;
revoke all on function public.manage_profile(uuid,uuid,text,jsonb,text),public.reserve_user_action(uuid) from public,anon,authenticated;
grant execute on function public.manage_profile(uuid,uuid,text,jsonb,text),public.reserve_user_action(uuid) to service_role;

create or replace function private.active_role() returns public.app_role language sql stable security definer set search_path='' as $$
 select p.role from public.profiles p
 join auth.sessions s on s.user_id=p.id and s.id::text=auth.jwt()->>'session_id'
 where p.id=auth.uid() and p.active and not p.must_change_password
$$;

create function public.current_session_is_active() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from auth.sessions s join public.profiles p on p.id=s.user_id
 where s.user_id=auth.uid() and s.id::text=auth.jwt()->>'session_id' and p.active
 and not exists(select 1 from private.password_resets r where r.target=p.id))
$$;
revoke all on function public.current_session_is_active() from public,anon;
grant execute on function public.current_session_is_active() to authenticated;
