-- DISPOSABLE TEST FIXTURE ONLY. Never apply to production NEXUS.
-- Creates the minimum private nexus shape required by the owner-scoped overview
-- migration so main-branch CI can exercise the real function and RLS boundary.
begin;

do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end;
$roles$;

create schema if not exists nexus;
revoke all on schema nexus from public, anon, authenticated;

create table if not exists nexus.agents (
  id uuid primary key default gen_random_uuid(),
  division_code text not null check (division_code ~ '^0[1-8]$'),
  name text not null,
  version text not null,
  status text not null default 'disabled' check (status in ('proposed','approved','disabled','retired')),
  capability_manifest jsonb not null default '{}'::jsonb,
  permission_profile_id text,
  prompt_revision text not null default 'fixture',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (division_code, name, version)
);

create table if not exists nexus.tasks (
  id uuid primary key default gen_random_uuid(),
  task_type text not null,
  requested_by text not null,
  assigned_agent_id uuid references nexus.agents(id) on delete restrict,
  status text not null default 'queued' check (status in ('queued','claimed','running','succeeded','failed','cancelled','dead_letter')),
  priority smallint not null default 0,
  autonomy_stage text not null default 'observe' check (autonomy_stage in ('observe','propose','approved_execute')),
  input_ref text,
  output_ref text,
  idempotency_key text not null,
  attempt_count integer not null default 0,
  max_attempts integer not null default 1,
  available_at timestamptz not null default now(),
  deadline_at timestamptz,
  lease_owner text,
  lease_expires_at timestamptz,
  fencing_token bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (requested_by, idempotency_key)
);

create table if not exists nexus.runtime_controls (
  id boolean primary key default true check (id = true),
  worker_enabled boolean not null default false,
  paused boolean not null default true,
  kill_switch boolean not null default true,
  daily_budget_usd numeric(12,4) not null default 0,
  max_concurrency smallint not null default 1,
  autonomy_stage smallint not null default 0,
  updated_by text not null default 'fixture',
  reason text not null default 'fail-closed fixture',
  updated_at timestamptz not null default now()
);

create table if not exists nexus.audit_events (
  id uuid primary key default gen_random_uuid(),
  actor_type text not null,
  actor_id text not null,
  action text not null,
  entity_type text not null,
  entity_id text,
  outcome text not null check (outcome in ('success','denied','failure')),
  correlation_id text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

do $rls$
declare t text;
begin
  foreach t in array array['agents','tasks','runtime_controls','audit_events'] loop
    execute format('alter table nexus.%I enable row level security', t);
    execute format('alter table nexus.%I force row level security', t);
    execute format('revoke all on table nexus.%I from public,anon,authenticated', t);
  end loop;
end;
$rls$;

-- Compatible with both the minimal fixture shape and the canonical NEXUS schema
-- applied by 20261127_0001..20261204_0007 (prompt_revision is NOT NULL there).
insert into nexus.agents (id, division_code, name, version, status, prompt_revision)
values
  ('00000000-0000-4000-8000-000000000001', '04', 'Quant Trading Agent', '1.0.0', 'approved', 'fixture'),
  ('00000000-0000-4000-8000-000000000002', '01', 'Security Agent', '1.0.0', 'approved', 'fixture')
on conflict (division_code, name, version) do nothing;

insert into nexus.runtime_controls
  (id, worker_enabled, paused, kill_switch, autonomy_stage, max_concurrency, daily_budget_usd)
values (true, true, false, false, 1, 1, 0)
on conflict (id) do update set worker_enabled=excluded.worker_enabled,
  paused=excluded.paused, kill_switch=excluded.kill_switch,
  autonomy_stage=excluded.autonomy_stage, max_concurrency=excluded.max_concurrency,
  daily_budget_usd=excluded.daily_budget_usd, updated_by='fixture',
  reason='fixture Stage 1 for owner-scoped overview smoke', updated_at=now();

insert into nexus.tasks (id, task_type, requested_by, status, idempotency_key, created_at)
values
  ('00000000-0000-4000-8000-000000000101', 'quant.analyze', 'owner-A', 'succeeded', 'fixture-a-1', now() - interval '2 minutes'),
  ('00000000-0000-4000-8000-000000000102', 'system.healthcheck', 'owner-A', 'queued', 'fixture-a-2', now() - interval '1 minute'),
  ('00000000-0000-4000-8000-000000000103', 'quant.analyze', 'owner-B', 'succeeded', 'fixture-b-1', now())
on conflict (id) do nothing;

insert into nexus.audit_events (actor_type, actor_id, action, entity_type, outcome, correlation_id)
values
  ('user', 'owner-A', 'task.finish', 'task', 'success', 'fixture-a'),
  ('user', 'owner-B', 'task.finish', 'task', 'success', 'fixture-b');

commit;
