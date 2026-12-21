-- Durable, idempotent store for isolated Quant strategy research evaluations.
begin;
create table if not exists nexus.quant_research_evaluations (
  provenance_ref text primary key check (length(provenance_ref) between 1 and 512),
  scope jsonb not null check (jsonb_typeof(scope)='object'),
  metrics jsonb not null check (jsonb_typeof(metrics)='object'),
  sample_count integer not null check (sample_count >= 0),
  generated_at timestamptz not null default clock_timestamp()
);
alter table nexus.quant_research_evaluations enable row level security;
alter table nexus.quant_research_evaluations force row level security;
revoke all on table nexus.quant_research_evaluations from public,anon,authenticated,service_role;
commit;
