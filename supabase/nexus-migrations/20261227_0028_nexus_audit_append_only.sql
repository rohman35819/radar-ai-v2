-- Additive append-only protection for nexus.audit_events (Hambatan 9).
-- Disposable CI only; never apply to production without explicit BOS approval.
--
-- Gap: canonical 20261127_0001 relies on RLS FORCE and revoked table grants,
-- but service_role (SECURITY DEFINER RPCs) can still UPDATE/DELETE audit rows.
-- The unused radar_agent prototype already had an append-only trigger
-- (db/migrations/001_agent_platform.sql); this brings the same invariant to the
-- canonical nexus audit log without new tables, grants or RLS changes.
begin;

create or replace function nexus.reject_audit_event_mutation()
returns trigger language plpgsql
set search_path = pg_catalog, nexus as $$
begin
  raise exception 'nexus.audit_events is append-only'
    using errcode = '55000';
end
$$;

drop trigger if exists audit_events_append_only on nexus.audit_events;
create trigger audit_events_append_only
  before update or delete on nexus.audit_events
  for each row execute function nexus.reject_audit_event_mutation();

comment on trigger audit_events_append_only on nexus.audit_events is
  'Append-only invariant for canonical NEXUS audit events; blocks UPDATE/DELETE including privileged roles.';
commit;
