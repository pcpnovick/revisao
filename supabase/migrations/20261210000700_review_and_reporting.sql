create function public.dashboard_breakdown(first_day date,last_day date,dimension text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(); start_utc timestamptz:=first_day::timestamp at time zone 'America/Sao_Paulo';
 end_utc timestamptz:=(last_day+1)::timestamp at time zone 'America/Sao_Paulo'; response jsonb;
begin
 if first_day is null or last_day is null or last_day-first_day not between 0 and 366
  or dimension not in ('tear','artigo','cor','cliente','pedido','revisor','revisadeira','qualidade','dia','semana','mes')
 then raise exception 'VALIDATION: filtros inválidos'; end if;
 with cohort as (
  select i.id,i.actual_meters,i.expected_meters,i.is_second_quality,
   case dimension
    when 'revisor' then p.full_name
    when 'revisadeira' then m.name
    when 'qualidade' then nullif(lower(regexp_replace(btrim(i.second_quality_reason),'\s+',' ','g')),'')
    when 'dia' then to_char(i.finished_at at time zone 'America/Sao_Paulo','YYYY-MM-DD')
    when 'semana' then to_char(date_trunc('week',i.finished_at at time zone 'America/Sao_Paulo'),'YYYY-MM-DD')
    when 'mes' then to_char(i.finished_at at time zone 'America/Sao_Paulo','YYYY-MM')
    else i.piece_snapshot->>dimension
   end as label
  from public.inspections i
  join public.profiles p on p.id=i.current_reviewer_id join public.machines m on m.id=i.current_machine_id
  where i.deleted_at is null and i.is_current_result and i.status='completed' and i.finished_at>=start_utc and i.finished_at<end_utc
  and (dimension<>'qualidade' or i.is_second_quality)
 ), aggregated as (
  select coalesce(nullif(label,''),'Sem informação') label,count(*) pieces,sum(actual_meters) meters,
  sum(expected_meters) expected,sum(case when is_second_quality then actual_meters else 0 end) second_meters
  from cohort group by 1 order by pieces desc,1 limit 100
 ), activity as (
  select coalesce(sum(extract(epoch from least(coalesce(s.ended_at,now()),end_utc)-greatest(s.started_at,start_utc)))/3600,0) hours
  from public.inspection_segments s join public.inspections i on i.id=s.inspection_id
  where i.deleted_at is null and s.started_at<least(end_utc,now()) and coalesce(s.ended_at,now())>start_utc
 )
 select jsonb_build_object('activity_hours',activity.hours,'rows',coalesce((select jsonb_agg(aggregated order by pieces desc,label) from aggregated),'[]'))
 into response from activity;
 return response;
end $$;
revoke all on function public.dashboard_breakdown(date,date,text) from public,anon;
grant execute on function public.dashboard_breakdown(date,date,text) to authenticated;

create function public.compare_import_codes(codes text[])
returns table(codigo_barras text, snapshot jsonb)
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true);
begin
 if coalesce(cardinality(codes),0)>1000 then raise exception 'VALIDATION: limite de fichas'; end if;
 return query select p.codigo_barras,to_jsonb(p)-array['id','created_at','updated_at','deleted_by','source_item_id']
 from public.fabric_pieces p where p.codigo_barras=any(codes);
end $$;
revoke all on function public.compare_import_codes(text[]) from public,anon;
grant execute on function public.compare_import_codes(text[]) to authenticated;

create function public.update_setting(setting text, amount int, reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); previous jsonb;
begin
 if nullif(btrim(reason),'') is null or amount is null or
 not (case setting when 'concluded_days' then amount between 1 and 366 when 'variance_percent' then amount between 1 and 1000
 when 'long_running_hours' then amount between 1 and 720 when 'long_paused_hours' then amount between 1 and 720 else false end)
 then raise exception 'VALIDATION: configuração ou justificativa inválida'; end if;
 select value into previous from public.app_settings where key=setting for update;
 update public.app_settings set value=to_jsonb(amount),updated_at=now() where key=setting;
 perform private.audit('update','setting',null,jsonb_build_object(setting,previous),jsonb_build_object(setting,amount),reason);
 return to_jsonb(amount);
end $$;
revoke all on function public.update_setting(text,int,text) from public,anon;
grant execute on function public.update_setting(text,int,text) to authenticated;

create function public.correct_piece(target uuid, patch jsonb, expected_version timestamptz, reason text, request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=private.require_actor(true); before_record public.fabric_pieces; changed public.fabric_pieces;
 official text; formal_id uuid; receipt jsonb;
begin
 receipt:=private.reserve(actor,request_id,'correct_piece',jsonb_build_array(target,patch,expected_version,reason));
 if receipt is not null then return receipt; end if;
 if nullif(btrim(reason),'') is null or jsonb_typeof(patch) is distinct from 'object'
 or exists(select 1 from jsonb_object_keys(patch) k where k not in
 ('tear','artigo','situacao_microdata','cor','batidas','descricao_artigo','descricao_cor','metragem_prevista','rolo_urdume',
 'item','numero_peca','ligamento_tear','pedido','cliente','numero_op'))
 then raise exception 'VALIDATION: revisão cadastral inválida'; end if;
 select * into before_record from public.fabric_pieces where id=target and deleted_at is null for update;
 if not found then raise exception 'NOT_FOUND'; end if;
 if before_record.updated_at is distinct from expected_version then raise exception 'CONFLICT: cadastro alterado'; end if;
 if exists(select 1 from public.inspections where piece_id=target and status in ('running','paused') and deleted_at is null)
 then raise exception 'CONFLICT: peça em revisão'; end if;
 if (patch?'batidas' and (jsonb_typeof(patch->'batidas') is distinct from 'number' or scale((patch->>'batidas')::numeric)>3))
 or (patch?'metragem_prevista' and (jsonb_typeof(patch->'metragem_prevista') is distinct from 'number' or scale((patch->>'metragem_prevista')::numeric)>3))
 then raise exception 'VALIDATION: metragem ou batidas inválidas'; end if;
 changed:=jsonb_populate_record(before_record,patch);
 if exists(select 1 from unnest(array[changed.tear,changed.artigo,changed.situacao_microdata,changed.cor,changed.descricao_artigo,changed.item,changed.numero_peca,changed.ligamento_tear]) as v where nullif(btrim(v),'') is null)
 then raise exception 'VALIDATION: campo obrigatório vazio'; end if;
 formal_id:=before_record.production_order_id;
 if patch?'numero_op' then
  formal_id:=null;
  official:=nullif(btrim(patch->>'numero_op'),'');
  if official is not null then
   insert into public.production_orders(numero_op) values(official) on conflict(numero_op) do nothing;
   select id into formal_id from public.production_orders where numero_op=official and deleted_at is null;
   if not found then raise exception 'CONFLICT: OP arquivada'; end if;
  end if;
 end if;
 update public.fabric_pieces p set
 production_order_id=formal_id,tear=changed.tear,artigo=changed.artigo,situacao_microdata=changed.situacao_microdata,
 cor=changed.cor,batidas=changed.batidas,descricao_artigo=changed.descricao_artigo,descricao_cor=nullif(btrim(changed.descricao_cor),''),
 descricao_completa=concat_ws(' ',btrim(changed.descricao_artigo),nullif(btrim(changed.descricao_cor),'')),
 metragem_prevista=changed.metragem_prevista,rolo_urdume=nullif(btrim(changed.rolo_urdume),''),
 item=changed.item,numero_peca=changed.numero_peca,ligamento_tear=changed.ligamento_tear,pedido=changed.pedido,cliente=changed.cliente,
 updated_at=clock_timestamp() where id=target returning * into changed;
 perform private.audit('correct','piece',target,to_jsonb(before_record),to_jsonb(changed),reason);
 return private.receipt(actor,request_id,to_jsonb(changed));
end $$;
revoke all on function public.correct_piece(uuid,jsonb,timestamptz,text,uuid) from public,anon;
grant execute on function public.correct_piece(uuid,jsonb,timestamptz,text,uuid) to authenticated;
