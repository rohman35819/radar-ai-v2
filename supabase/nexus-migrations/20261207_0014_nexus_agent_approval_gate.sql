-- Owner-approved Agent Registry governance. Additive and fail-closed.
-- No production migration, Edge deployment, agent promotion or permission
-- change is performed by this file. The owner registry starts EMPTY: every
-- approval action is denied until BOS deliberately bootstraps one JWT subject.
begin;

-- Complete the registry metadata required by every division: unique division
-- code, directive-aligned display alias, responsibility description, allowed
-- task types and validation evidence. Existing capabilities are preserved.
update nexus.agents
set capability_manifest = capability_manifest || jsonb_build_object(
  'directive_alias', case division_code
    when '01' then 'Security Agent' when '02' then 'Intelligence & UI Agent'
    when '03' then 'Exchange Agent' when '04' then 'Quant Trading Agent'
    when '05' then 'QA & System Health Agent' when '06' then 'Agent Platform Agent'
    when '07' then 'Memory & Knowledge Agent' else 'Procurement & Infrastructure Agent' end,
  'description', case division_code
    when '01' then 'Audit keamanan, permission, paparan secret, dan kebijakan akses. Observasi dan proposal saja.'
    when '02' then 'Analisis informasi, evaluasi dashboard, dan rekomendasi UI tanpa mengubah kontrak API lama.'
    when '03' then 'Pemeriksaan status koneksi exchange dan informasi akun secara read-only; tanpa order dan withdrawal.'
    when '04' then 'Analisis kuantitatif, formula, sinyal, evaluasi risiko, dan proposal trading; bukan order.'
    when '05' then 'Pengujian sistem, pemeriksaan kesehatan divisi, dan validasi hasil pekerjaan secara independen.'
    when '06' then 'Mengelola Agent Registry, status agen, runtime, task orchestration, dan koordinasi antaragen.'
    when '07' then 'Mengelola memori, knowledge base, pencarian informasi, dan kesinambungan pekerjaan RADAR AI.'
    else 'Riset layanan gratis, evaluasi infrastruktur, pemantauan biaya, dan rekomendasi teknologi.' end,
  'allowed_tasks', case division_code
    when '01' then '["division.audit"]'::jsonb
    when '02' then '["division.audit","division.research"]'::jsonb
    when '03' then '["division.audit"]'::jsonb
    when '04' then '["quant.analyze"]'::jsonb
    when '05' then '["division.audit"]'::jsonb
    when '06' then '["orchestration.handoff","division.audit"]'::jsonb
    when '07' then '["division.audit","division.research"]'::jsonb
    else '["division.research"]'::jsonb end,
  'validation_status', case when division_code='04' then 'APPROVED_LIVE_QUANT_EVIDENCE' else 'PENDING_OWNER_APPROVAL' end,
  'validation_evidence', case division_code
    when '04' then 'live quant.analyze task succeeded; proposal-only; 631/631 npm; 44/44 SQL chain'
    when '06' then 'registry/orchestrator SQL smoke + deterministic routing + division health; 631/631 npm; 44/44 SQL chain'
    when '07' then 'provenance memory RPC smoke + owner/division-scoped retrieval; 631/631 npm; 44/44 SQL chain'
    else 'bounded executor + skill descriptor + persisted result + evaluation smoke; 631/631 npm; 44/44 SQL chain' end
), updated_at = now()
where division_code ~ '^0[1-8]$';

create table if not exists nexus.owner_subject_registry (
  subject text primary key check (char_length(subject) between 1 and 128
    and subject ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  assurance_level text not null check (assurance_level in ('anonymous_jwt','verified_identity')),
  label text not null default '' check (char_length(label) <= 80),
  status text not null default 'active' check (status in ('active','revoked')),
  granted_by text not null check (char_length(granted_by) between 1 and 128),
  reason text not null check (char_length(reason) between 3 and 1200),
  created_at timestamptz not null default now()
);
alter table nexus.owner_subject_registry enable row level security;
alter table nexus.owner_subject_registry force row level security;
revoke all on table nexus.owner_subject_registry from public,anon,authenticated;

-- One-time bootstrap. The assurance level is recorded honestly: possession of
-- the anonymous NEXUS JWT is not strong MFA or a verified human identity.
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
  if exists (select 1 from nexus.owner_subject_registry) then return false; end if;
  insert into nexus.owner_subject_registry
    (subject, assurance_level, label, status, granted_by, reason)
  values (p_subject, p_assurance_level, 'Primary NEXUS owner session', 'active', 'bootstrap', p_reason);
  insert into nexus.audit_events
    (actor_type, actor_id, action, entity_type, entity_id, outcome, correlation_id, metadata)
  values ('owner', p_subject, 'owner_subject.bootstrap', 'owner_subject', p_subject,
          'success', gen_random_uuid()::text,
          jsonb_build_object('assurance_level', p_assurance_level, 'reason', p_reason));
  return true;
end;
$fn$;

-- Single-agent decision gate. Caller subject must be registered and active.
create or replace function public.nexus_owner_agent_decision(
 p_owner_subject text, p_agent_id uuid, p_decision text, p_reason text, p_expected_version text
) returns boolean
language plpgsql security definer set search_path = pg_catalog, nexus
as $fn$
declare
  v_agent nexus.agents%rowtype;
  v_from text;
  v_to text;
begin
  if not exists (
    select 1 from nexus.owner_subject_registry
    where subject = p_owner_subject and status = 'active'
  ) then
    raise exception 'owner subject not authorized' using errcode = '42501';
  end if;
  if p_agent_id is null or p_decision not in ('approve','disable','reject')
     or p_reason is null or char_length(p_reason) not between 3 and 1200
     or p_expected_version is null or char_length(p_expected_version) not between 1 and 20 then
    raise exception 'invalid agent decision' using errcode = '22023';
  end if;

  select * into v_agent from nexus.agents where id = p_agent_id for update;
  if not found or v_agent.version <> p_expected_version then return false; end if;

  if v_agent.capability_manifest->>'merge_code' = 'true'
     or v_agent.capability_manifest->>'deploy' = 'true'
     or v_agent.capability_manifest->>'change_permissions' = 'true'
     or v_agent.capability_manifest->>'read_secrets' = 'true'
     or v_agent.capability_manifest->>'execute_trade' = 'true'
     or v_agent.capability_manifest->>'withdraw' = 'true'
     or v_agent.capability_manifest->>'activate_paid_service' = 'true'
     or jsonb_typeof(v_agent.capability_manifest->'allowed_tasks') is distinct from 'array' then
    raise exception 'agent capability manifest failed allowlist validation' using errcode = '23514';
  end if;

  v_from := v_agent.status;
  if p_decision = 'approve' then
    if v_from = 'approved' then return false; end if;
    v_to := 'approved';
  elsif p_decision = 'disable' then
    if v_from in ('disabled','retired') then return false; end if;
    v_to := 'disabled';
  else
    -- Repository status vocabulary has no 'rejected' state; a rejected proposal
    -- is disabled and the decision is recorded immutably in the audit trail.
    if v_from <> 'proposed' then return false; end if;
    v_to := 'disabled';
  end if;

  update nexus.agents set status = v_to, updated_at = now() where id = p_agent_id;
  insert into nexus.audit_events
    (actor_type, actor_id, action, entity_type, entity_id, outcome, correlation_id, metadata)
  values
    ('owner', p_owner_subject, 'agent.approval_decision', 'agent', p_agent_id::text,
     'success', gen_random_uuid()::text,
     jsonb_build_object('decision', p_decision, 'reason', p_reason,
       'from_status', v_from, 'to_status', v_to,
       'division_code', v_agent.division_code, 'version', p_expected_version,
       'capability_manifest', v_agent.capability_manifest));
  return true;
end;
$fn$;

create or replace function public.nexus_agent_registry_report(p_owner_subject text)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, nexus
as $fn$
declare v_assurance text; v_agents jsonb; v_decisions jsonb;
begin
  select assurance_level into v_assurance from nexus.owner_subject_registry
  where subject = p_owner_subject and status = 'active';
  if v_assurance is null then
    raise exception 'owner subject not authorized' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'division_code', a.division_code,
    'name', a.name,
    'version', a.version,
    'status', a.status,
    'description', a.capability_manifest->>'description',
    'directive_alias', a.capability_manifest->>'directive_alias',
    'capabilities', a.capability_manifest - 'description' - 'directive_alias' - 'validation_evidence',
    'allowed_tasks', a.capability_manifest->'allowed_tasks',
    'validation_status', a.capability_manifest->>'validation_status',
    'validation_evidence', a.capability_manifest->>'validation_evidence',
    'permission_profile_id', a.permission_profile_id,
    'skills', coalesce((
      select jsonb_agg(jsonb_build_object('skill', split_part(s.name, ':', 2),
                                          'version', s.version, 'status', s.status)
                       order by s.name)
      from nexus.skills s
      where s.status='approved' and s.name like 'division-' || a.division_code || ':%'
    ), '[]'::jsonb)
  ) order by a.division_code), '[]'::jsonb) into v_agents
  from nexus.agents a where a.division_code ~ '^0[1-8]$';

  select coalesce(jsonb_agg(jsonb_build_object(
    'action', e.action, 'outcome', e.outcome,
    'division_code', e.metadata->>'division_code',
    'decision', e.metadata->>'decision',
    'from_status', e.metadata->>'from_status',
    'to_status', e.metadata->>'to_status',
    'created_at', e.created_at
  ) order by e.created_at desc), '[]'::jsonb) into v_decisions
  from nexus.audit_events e where e.action = 'agent.approval_decision';

  return jsonb_build_object(
    'status', 'GOVERNED', 'scope', 'ALL_DIVISIONS_METADATA_ONLY',
    'owner_assurance_level', v_assurance,
    'generated_at', now(), 'agents', v_agents, 'decisions', v_decisions,
    'execution_mode', 'OBSERVE_PROPOSE_ONLY'
  );
end;
$fn$;

-- Approval decisions and owner bootstrap must be append-only.
create or replace function nexus.audit_events_immutable()
returns trigger language plpgsql set search_path = pg_catalog, nexus as $tr$
begin
  raise exception 'audit events are append-only' using errcode = '23514';
end;
$tr$;
drop trigger if exists audit_events_immutable on nexus.audit_events;
create trigger audit_events_immutable
before update or delete on nexus.audit_events
for each row execute function nexus.audit_events_immutable();

revoke all on function public.nexus_bootstrap_owner_subject(text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_bootstrap_owner_subject(text,text,text) to service_role;
revoke all on function public.nexus_owner_agent_decision(text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_owner_agent_decision(text,uuid,text,text,text) to service_role;
revoke all on function public.nexus_agent_registry_report(text) from public,anon,authenticated;
grant execute on function public.nexus_agent_registry_report(text) to service_role;

do $invariant$
begin
  if (select count(distinct division_code) from nexus.agents where division_code ~ '^0[1-8]$') <> 8 then
    raise exception 'all eight divisions must be registered';
  end if;
  if (select count(*) from nexus.agents where division_code='04' and status='approved') <> 1 then
    raise exception 'Division 04 must remain the only approved agent';
  end if;
  if exists (
    select 1 from nexus.agents where division_code ~ '^0[1-8]$'
      and (capability_manifest->>'merge_code'='true' or capability_manifest->>'deploy'='true'
        or capability_manifest->>'change_permissions'='true' or capability_manifest->>'read_secrets'='true'
        or capability_manifest->>'execute_trade'='true' or capability_manifest->>'withdraw'='true'
        or capability_manifest->>'activate_paid_service'='true')
  ) then raise exception 'forbidden capability in registered agent'; end if;
  if (select count(*) from nexus.skills where name ~ '^division-0[1-8]:' and status='approved') <> 8 then
    raise exception 'each division must have an approved read-only skill descriptor';
  end if;
end;
$invariant$;

commit;
