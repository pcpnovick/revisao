create table private.integration_nonces (
  nonce uuid primary key,
  expires_at timestamptz not null
);
create index integration_nonce_expiry_idx on private.integration_nonces(expires_at);

create table private.integration_receipts (
  event_id uuid primary key,
  schema_version int not null check(schema_version=1),
  source_project text not null check(source_project='dbtoakjitjbddfjyknaj'),
  source_import_id uuid not null,
  source_actor_id uuid not null,
  source_kind text not null check(source_kind in ('live_import','backfill')),
  file_name text not null,
  manifest_hash text not null check(manifest_hash ~ '^[a-f0-9]{64}$'),
  pdf_hash text not null check(pdf_hash ~ '^[a-f0-9]{64}$'),
  target_batch_id uuid unique references public.imports(id),
  state text not null default 'received' check(state in ('received','committed','conflict')),
  result jsonb,
  received_at timestamptz not null default now(),
  committed_at timestamptz
);

create table private.integration_items (
  event_id uuid not null references private.integration_receipts,
  source_order_id uuid not null,
  codigo_barras text not null,
  target_piece_id uuid references public.fabric_pieces(id),
  target_import_item_id uuid references public.import_items(id),
  outcome text not null,
  reason text,
  primary key(event_id,source_order_id)
);
alter table private.integration_nonces enable row level security;
alter table private.integration_receipts enable row level security;
alter table private.integration_items enable row level security;
revoke all on private.integration_nonces,private.integration_receipts,private.integration_items from public,anon,authenticated,service_role;

create function public.receive_kanban_begin(p_manifest jsonb,p_hash text,p_nonce uuid,p_sent_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved private.integration_receipts; event uuid:=(p_manifest->>'event_id')::uuid;
begin
  if p_sent_at is null or abs(extract(epoch from now()-p_sent_at))>300 then return jsonb_build_object('error','STALE_REQUEST'); end if;
  delete from private.integration_nonces where expires_at < now();
  insert into private.integration_nonces values(p_nonce,now()+interval '10 minutes') on conflict do nothing;
  if not found then return jsonb_build_object('error','REPLAY'); end if;
  perform private.lock_pdf_batch(event);
  if exists(select from private.pdf_cleanup where path=event::text||'/'||(p_manifest#>>'{file,sha256}')||'.pdf') then
    return jsonb_build_object('error','PDF_CLEANUP');
  end if;
  insert into private.integration_receipts(event_id,schema_version,source_project,source_import_id,source_actor_id,source_kind,file_name,manifest_hash,pdf_hash)
  values(event,(p_manifest->>'schema_version')::int,p_manifest->>'source_project',(p_manifest->>'source_import_id')::uuid,
    (p_manifest->>'source_actor_id')::uuid,p_manifest->>'source_kind',p_manifest#>>'{file,name}',p_hash,p_manifest#>>'{file,sha256}')
  on conflict(event_id) do nothing;
  select * into strict saved from private.integration_receipts where event_id=event;
  if saved.manifest_hash<>p_hash or saved.pdf_hash is distinct from p_manifest#>>'{file,sha256}' then
    return jsonb_build_object('error','EVENT_CHANGED');
  end if;
  return jsonb_build_object('receipt',saved.result);
end $$;

create function public.receive_kanban_commit(p_manifest jsonb,p_hash text,p_file jsonb,p_scope jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved private.integration_receipts; event uuid:=(p_manifest->>'event_id')::uuid;
  outcome jsonb; counts jsonb; destination uuid;
begin
  perform private.lock_pdf_batch(event);
  select * into strict saved from private.integration_receipts where event_id=event for update;
  if saved.manifest_hash is distinct from p_hash or saved.pdf_hash is distinct from p_file->>'sha256' then
    raise exception 'EVENT_CHANGED';
  end if;
  if saved.result is not null then return saved.result; end if;
  if jsonb_array_length(p_scope)<>jsonb_array_length(p_manifest->'items') then raise exception 'INVALID_SCOPE'; end if;
  if jsonb_array_length(p_file->'pieces')>0 then
    if exists(select from private.pdf_cleanup where path=event::text||'/'||saved.pdf_hash||'.pdf') then raise exception 'PDF_CLEANUP'; end if;
    perform private.stage_import_as(event,jsonb_build_array(p_file),null,'kanban');
    update public.imports set extraction_verified=true where id=event;
    insert into public.audit_logs(actor_id,action,entity_type,entity_id,before_data,after_data,reason,source_system)
    select null,'correct_extraction','import',event,
      jsonb_build_object('field',c.key,'value',c.value->'before'),
      jsonb_build_object('field',c.key,'value',c.value->'after','code',piece#>>'{normalized,codigo_barras}'),c.value->>'reason','kanban'
    from jsonb_array_elements(p_file->'pieces') piece
    cross join lateral jsonb_each(coalesce(piece->'corrections','{}'::jsonb)) c;
    counts:=private.commit_import_as(event,event,null,'kanban');
    destination:=event;
  else
    counts:=jsonb_build_object('novas',0,'iguais',0,'conflitos',0,'omitidas',0,'metros_novos',0);
  end if;
  insert into private.integration_items(event_id,source_order_id,codigo_barras,target_piece_id,target_import_item_id,outcome,reason)
  select event,(s->>'source_order_id')::uuid,s->>'codigo_barras',p.id,i.id,
    coalesce(s->>'outcome',i.outcome),s->>'reason'
  from jsonb_array_elements(p_scope) s
  left join public.import_files f on f.import_id=destination
  left join public.import_items i on i.file_id=f.id and i.page_no=(s->>'source_page')::int and i.block_no=(s->>'source_region')::int
  left join public.fabric_pieces p on p.codigo_barras=s->>'codigo_barras' and i.id is not null;
  select jsonb_build_object('event_id',event,'manifest_hash',p_hash,'pdf_hash',saved.pdf_hash,'target_batch_id',destination,
    'counts',counts||jsonb_build_object('pendentes',count(*) filter(where i.outcome='pending')),
    'state',case when bool_or(i.outcome in ('conflict','pending')) then 'conflict' else 'synced' end,
    'items',coalesce(jsonb_agg(jsonb_build_object('source_order_id',i.source_order_id,'codigo_barras',i.codigo_barras,
    'outcome',i.outcome,'reason',i.reason) order by i.source_order_id),'[]')) into outcome
  from private.integration_items i where i.event_id=event;
  update private.integration_receipts set state=case when outcome->>'state'='conflict' then 'conflict' else 'committed' end,
    result=outcome,target_batch_id=destination,committed_at=now() where event_id=event;
  return outcome;
end $$;

revoke all on function public.receive_kanban_begin(jsonb,text,uuid,timestamptz),public.receive_kanban_commit(jsonb,text,jsonb,jsonb)
from public,anon,authenticated;
grant execute on function public.receive_kanban_begin(jsonb,text,uuid,timestamptz),public.receive_kanban_commit(jsonb,text,jsonb,jsonb)
to service_role;

create function public.review_import_origins(p_offset int default 0) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_actor(true);
  return (select coalesce(jsonb_agg(to_jsonb(r)),'[]') from (
    select r.event_id id,'kanban' source_system,r.file_name,r.received_at created_at,r.state status,r.result
    from private.integration_receipts r
    union all
    select i.id,i.source_system,(select string_agg(f.original_name,', ' order by f.original_name)
      from public.import_files f where f.import_id=i.id),i.created_at,i.status,i.result
    from public.imports i where i.source_system='manual'
    order by created_at desc,id desc limit 30 offset greatest(p_offset,0)
  ) r);
end $$;
revoke all on function public.review_import_origins(int) from public,anon;
grant execute on function public.review_import_origins(int) to authenticated;
