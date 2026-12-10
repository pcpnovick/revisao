create type public.app_role as enum ('admin','revisor');
create type public.inspection_status as enum ('running','paused','completed','cancelled');
create table public.profiles (
 id uuid primary key references auth.users(id), login text not null unique,
 full_name text not null check (length(trim(full_name))>0), role public.app_role not null default 'revisor',
 active boolean not null default true, must_change_password boolean not null default true,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 check(login=lower(trim(login)) and login ~ '^[a-z0-9._-]{3,40}$')
);
create table public.machines (
 id uuid primary key default gen_random_uuid(), code text not null unique,
 name text not null, description text, location text, active boolean not null default true,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index machines_code_ci on public.machines(lower(code));
create table public.pause_reasons (
 id uuid primary key default gen_random_uuid(), code text not null unique, name text not null,
 requires_details boolean not null default false, active boolean not null default true,
 created_at timestamptz not null default now()
);
insert into public.pause_reasons(code,name,requires_details) values
 ('SHIFT_END','Fim de turno',false),('MACHINE_STOP','Parada de máquina',false),
 ('PRIORITY_CHANGE','Mudança de prioridade',false),('POWER_OUTAGE','Queda de Energia',false),('OTHER','Outros',true)
 on conflict(code) do nothing;
create table public.imports (
 id uuid primary key default gen_random_uuid(), created_by uuid not null references public.profiles(id),
 status text not null check(status in ('draft','validating','ready','committed','failed','cancelled')),
 created_at timestamptz not null default now(), committed_at timestamptz, parser_version text not null,
 result jsonb not null default '{}'::jsonb
);
create table public.import_files (
 id uuid primary key default gen_random_uuid(), import_id uuid not null references public.imports(id),
 original_name text not null, storage_path text not null, sha256 text not null,
 page_count integer check(page_count>0), created_at timestamptz not null default now()
);
create index import_files_hash_idx on public.import_files(sha256);
create table public.import_items (
 id uuid primary key default gen_random_uuid(), file_id uuid not null references public.import_files(id),
 page_no integer not null check(page_no>0), block_no integer not null check(block_no>0),
 raw_data jsonb not null, normalized_data jsonb not null, issues jsonb not null default '[]',
 selected boolean not null default true, outcome text,
 unique(file_id,page_no,block_no)
);
create table public.production_orders (
 id uuid primary key default gen_random_uuid(), numero_op text not null unique,
 created_at timestamptz not null default now(), deleted_at timestamptz
);
create table public.fabric_pieces (
 id uuid primary key default gen_random_uuid(), codigo_barras text not null unique check(length(trim(codigo_barras))>0),
 production_order_id uuid references public.production_orders(id),
 tear text not null, artigo text not null, situacao_microdata text not null, cor text not null,
 batidas numeric(10,3) not null check(batidas>=0), descricao_artigo text not null,
 descricao_cor text, descricao_completa text not null, metragem_prevista numeric(14,3) not null check(metragem_prevista>=0),
 rolo_urdume text, item text not null, numero_peca text not null, ligamento_tear text not null,
 pedido text, cliente text, lote_tecelagem text, data_impressao date,
 source_item_id uuid not null references public.import_items(id),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 deleted_at timestamptz, deleted_by uuid references public.profiles(id)
);
create table public.piece_yarns (
 id uuid primary key default gen_random_uuid(), piece_id uuid not null references public.fabric_pieces(id),
 kind text not null check(kind in ('warp','weft')), position integer not null check(position>0),
 sequence text, fio text not null, descricao text not null, lote text, quantidade numeric(14,3) check(quantidade>=0),
 unique(piece_id,kind,position)
);
create table public.inspections (
 id uuid primary key default gen_random_uuid(), piece_id uuid not null references public.fabric_pieces(id),
 started_by uuid not null references public.profiles(id), current_reviewer_id uuid not null references public.profiles(id),
 current_machine_id uuid not null references public.machines(id), finished_by uuid references public.profiles(id),
 status public.inspection_status not null, started_at timestamptz not null, finished_at timestamptz,
 expected_meters numeric(14,3) not null check(expected_meters>=0), actual_meters numeric(14,3),
 is_second_quality boolean, second_quality_reason text, observations text,
 piece_snapshot jsonb not null, is_current_result boolean not null default false,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 deleted_at timestamptz, deleted_by uuid references public.profiles(id),
 check(finished_at is null or finished_at>=started_at),
 check(status<>'completed' or (finished_at is not null and finished_by is not null and actual_meters is not null and actual_meters>0 and is_second_quality is not null)),
 check(is_second_quality is distinct from true or coalesce(length(trim(second_quality_reason)),0)>0),
 check(not is_current_result or status='completed')
);
create unique index inspections_piece_open_uq on public.inspections(piece_id) where status in ('running','paused') and deleted_at is null;
create unique index inspections_reviewer_running_uq on public.inspections(current_reviewer_id) where status='running' and deleted_at is null;
create unique index inspections_machine_running_uq on public.inspections(current_machine_id) where status='running' and deleted_at is null;
create unique index inspections_current_result_uq on public.inspections(piece_id) where is_current_result and deleted_at is null;
create index inspections_finished_idx on public.inspections(finished_at) where status='completed' and is_current_result and deleted_at is null;
create index inspections_open_idx on public.inspections(status,started_at) where status in ('running','paused') and deleted_at is null;
create table public.inspection_segments (
 id uuid primary key default gen_random_uuid(), inspection_id uuid not null references public.inspections(id),
 reviewer_id uuid not null references public.profiles(id), machine_id uuid not null references public.machines(id),
 started_at timestamptz not null, ended_at timestamptz,
 check(ended_at is null or ended_at>=started_at)
);
create unique index segments_open_uq on public.inspection_segments(inspection_id) where ended_at is null;
create index segments_time_idx on public.inspection_segments(inspection_id,started_at);
create table public.inspection_pauses (
 id uuid primary key default gen_random_uuid(), inspection_id uuid not null references public.inspections(id),
 reason_id uuid not null references public.pause_reasons(id), reason_snapshot text not null,
 details text, started_by uuid not null references public.profiles(id), ended_by uuid references public.profiles(id),
 machine_id uuid not null references public.machines(id), started_at timestamptz not null, ended_at timestamptz,
 check(ended_at is null or ended_at>=started_at)
);
create unique index pauses_open_uq on public.inspection_pauses(inspection_id) where ended_at is null;
create index pauses_time_idx on public.inspection_pauses(inspection_id,started_at);
create table public.pcp_requests (
 id uuid primary key default gen_random_uuid(), barcode text not null, requested_by uuid not null references public.profiles(id),
 machine_id uuid references public.machines(id), status text not null default 'pending' check(status in ('pending','resolved','cancelled')),
 created_at timestamptz not null default now(), resolved_at timestamptz, resolved_by uuid references public.profiles(id),
 piece_id uuid references public.fabric_pieces(id), occurrences integer not null default 1 check(occurrences>0), last_requested_at timestamptz not null default now()
);
create unique index pcp_pending_uq on public.pcp_requests(barcode) where status='pending';
create table public.pcp_request_events (
 id uuid primary key default gen_random_uuid(), request_id uuid not null references public.pcp_requests(id),
 requester_id uuid not null references public.profiles(id), machine_id uuid references public.machines(id), created_at timestamptz not null default now()
);
create table public.audit_logs (
 id bigint generated always as identity primary key, actor_id uuid references public.profiles(id),
 action text not null, entity_type text not null, entity_id uuid, reason text,
 before_data jsonb, after_data jsonb, created_at timestamptz not null default now()
);
create table public.app_settings (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
create schema if not exists private;
create table private.operation_keys (
 actor_id uuid not null references public.profiles(id), request_id uuid not null,
 operation text not null, payload_hash text not null, result jsonb,
 created_at timestamptz not null default now(), primary key(actor_id,request_id)
);
