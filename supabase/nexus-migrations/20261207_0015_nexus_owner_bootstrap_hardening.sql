-- Harden the one-time owner bootstrap. Additive replacement of the bootstrap
-- function only; it does not change anonymous NEXUS login, RLS on application
-- tables, or the agent approval gate.
begin;

-- Explicit, reviewed allowlist. No browser role can write it. The BOS owner
-- subject must be registered here out of band (a controlled migration or an
-- administrator action), never by an arbitrary anonymous session or from JSON.
create table if not exists nexus.owner_bootstrap_grant (
  subject text primary key check (char_length(subject) between 1 and 128
    and subject ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  granted_by text not null check (char_length(granted_by) between 1 and 128),
  reason text not null check (char_length(reason) between 3 and 1200),
  created_at timestamptz not null default now()
);
alter table nexus.owner_bootstrap_grant enable row level security;
alter table nexus.owner_bootstrap_grant force row level security;
revoke all on table nexus.owner_bootstrap_grant from public,anon,authenticated;

create or replace function public.nexus_bootstrap_owner_subject(
 p_subject text, p_assurance_level text, p_reason text
) returns boolean
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
begin
  if p_subject is null or char_length(p_subject) not between 1 and 128
     or p_subject !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
     or p_assurance_level is distinct from 'anonymous_jwt'
     or p_reason is null or char_length(p_reason) not between 3 and 1200 then
    raise exception 'invalid owner bootstrap' using errcode = '22023';
  end if;

  -- Fail closed: only a subject pre-approved by an administrator may claim
  -- ownership. A second anonymous session has no grant and is rejected.
  if not exists (select 1 from nexus.owner_bootstrap_grant where subject = p_subject) then
    raise exception 'subject is not authorized for owner bootstrap' using errcode = '42501';
  end if;
  if exists (select 1 from nexus.owner_subject_registry) then return false; end if;

  insert into nexus.owner_subject_registry
    (subject, assurance_level, label, status, granted_by, reason)
  values (p_subject, p_assurance_level, 'Primary NEXUS owner session', 'active', 'bootstrap', p_reason);

  insert into nexus.audit_events
    (actor_type, actor_id, action, entity_type, entity_id, outcome, correlation_id, metadata)
  values ('owner', p_subject, 'owner_subject.bootstrap', 'owner_subject', p_subject,
          'success', gen_random_uuid()::text,
          jsonb_build_object('assurance_level', p_assurance_level, 'reason', p_reason,
                             'authorization', 'reviewed_bootstrap_grant'));
  return true;
end;
$fn$;

revoke all on function public.nexus_bootstrap_owner_subject(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_bootstrap_owner_subject(text,text,text) to service_role;

commit;
