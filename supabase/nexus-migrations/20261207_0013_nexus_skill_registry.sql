-- Proposed-free, read-only Skill Registry descriptors for the eight divisions.
-- A skill row is descriptive metadata only. It grants no permission: execution
-- remains gated by nexus.agents capability manifests, queue allowlists and the
-- existing approval controls. No agent status or RLS/grant is changed here.
begin;

insert into nexus.skills (id, name, version, description, source_revision, status, permission_profile_id)
values
  ('00000000-0000-4000-8000-000000000401', 'division-01:security-readonly-audit', '1.0.0',
   'Read public security headers and repository findings; propose bounded patches. No secret access, merge, deploy or permission change.',
   'division-01@2026-12-07', 'approved', 'division-01-observe-propose-v1'),
  ('00000000-0000-4000-8000-000000000402', 'division-02:intelligence-ui-review', '1.0.0',
   'Read approved knowledge and public pages; review prompts, news and UI/UX without changing API contracts or merging code.',
   'division-02@2026-12-07', 'approved', 'division-02-intelligence-ui-observe-v1'),
  ('00000000-0000-4000-8000-000000000403', 'division-03:exchange-readonly-preflight', '1.0.0',
   'Read public market data and read-only exchange status; no order, no withdrawal and no API key handling.',
   'division-03@2026-12-07', 'approved', 'division-03-readonly-v1'),
  ('00000000-0000-4000-8000-000000000404', 'division-04:quant-signal-proposal', '1.0.0',
   'Run the deterministic quant engine on requested public symbols and report proposal-only signals; no paper/live order.',
   'division-04@2026-12-07', 'approved', 'quant-research-readonly-v1'),
  ('00000000-0000-4000-8000-000000000405', 'division-05:independent-qa-evidence', '1.0.0',
   'Run bounded tests and verify CI/build evidence separately from Hostless Build and verified LIVE state; no release approval.',
   'division-05@2026-12-07', 'approved', 'division-05-qa-observe-v1'),
  ('00000000-0000-4000-8000-000000000406', 'division-06:orchestration-route', '1.0.0',
   'Route goals through the existing deterministic orchestration RPC and track tasks, results and messages; no runtime-control or permission change.',
   'division-06@2026-12-07', 'approved', 'division-06-orchestrator-observe-v1'),
  ('00000000-0000-4000-8000-000000000407', 'division-07:memory-propose-scoped', '1.0.0',
   'Propose provenance-bearing memory and retrieve only approved in-scope records; no cross-division or confidential exposure.',
   'division-07@2026-12-07', 'approved', 'division-07-memory-observe-v1'),
  ('00000000-0000-4000-8000-000000000408', 'division-08:procurement-research', '1.0.0',
   'Research free/open-source tools and verify official terms and limits; recommend only, never activate paid services or store credentials.',
   'division-08@2026-12-07', 'approved', 'division-08-research-observe-v1')
on conflict (name, version) do update set
  description = excluded.description,
  source_revision = excluded.source_revision,
  permission_profile_id = excluded.permission_profile_id
where nexus.skills.status not in ('retired','disabled');

create or replace function public.nexus_skill_catalog(p_owner_subject text)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, nexus
as $fn$
begin
  if p_owner_subject is null or char_length(p_owner_subject) not between 1 and 128 then
    raise exception 'invalid owner' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'division_code', right(split_part(s.name, ':', 1), 2),
      'skill', split_part(s.name, ':', 2),
      'version', s.version,
      'description', s.description,
      'permission_profile_id', s.permission_profile_id,
      'status', s.status,
      'source_revision', s.source_revision
    ) order by s.name)
    from nexus.skills s
    where s.status = 'approved'
      and s.name ~ '^division-0[1-8]:[a-z0-9-]+$'
  ), '[]'::jsonb);
end;
$fn$;

revoke all on function public.nexus_skill_catalog(text) from public,anon,authenticated;
grant execute on function public.nexus_skill_catalog(text) to service_role;

commit;
