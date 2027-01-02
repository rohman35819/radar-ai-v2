-- Revert only the read API and audit immutability guard.
-- Keep the idempotent worker-tick index and sanitized task/worker writers; they are
-- backwards-compatible and prevent duplicate/secret-bearing diagnostics.
begin;
drop function if exists public.nexus_owner_audit_feed(text, integer);
drop trigger if exists nexus_audit_events_sanitize_insert on nexus.audit_events;
drop trigger if exists nexus_audit_events_no_update_delete on nexus.audit_events;
drop trigger if exists nexus_audit_events_no_truncate on nexus.audit_events;
drop function if exists public.nexus_reject_audit_mutation();
drop function if exists public.nexus_sanitize_audit_event_insert();
drop function if exists public.nexus_redact_audit_json(jsonb,text);
commit;
