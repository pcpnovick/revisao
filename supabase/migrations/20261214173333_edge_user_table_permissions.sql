-- Edge Functions access these tables after verifying the caller's session.
grant select, insert on table public.profiles to service_role;
grant insert on table public.audit_logs to service_role;
