create function public.create_reference(kind text,code text,name text,extra text,details boolean) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); identifier uuid; normalized text:=upper(btrim(code));
begin
 if normalized is null or normalized !~ '^[A-Z0-9_.-]{1,40}$' or coalesce(length(btrim(name)),0) not between 1 and 100 then raise exception 'VALIDATION: código ou nome inválido'; end if;
 case kind
 when 'machines' then insert into public.machines(code,name,location) values(normalized,btrim(name),nullif(btrim(extra),'')) returning id into identifier;
 when 'pause_reasons' then insert into public.pause_reasons(code,name,requires_details) values(normalized,btrim(name),details) returning id into identifier;
 else raise exception 'VALIDATION: cadastro desconhecido';
 end case;
 perform private.audit('create',kind,identifier,null,jsonb_build_object('code',normalized,'name',btrim(name)));
 return identifier;
end $$;
revoke all on function public.create_reference(text,text,text,text,boolean) from public,anon;
grant execute on function public.create_reference(text,text,text,text,boolean) to authenticated;

create policy board_broadcast_read on realtime.messages for select to authenticated
using ((select realtime.topic())='revisao:board' and (select private.active_role()) is not null);
create function private.board_changed() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform realtime.send('{}'::jsonb,'changed','revisao:board',true);
 return null;
end $$;
revoke all on function private.board_changed() from public,anon,authenticated;
create trigger board_piece_changed after insert or update on public.fabric_pieces for each statement execute function private.board_changed();
create trigger board_inspection_changed after insert or update on public.inspections for each statement execute function private.board_changed();
