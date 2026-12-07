-- Reverse the additive Agent Platform activation layer.
-- Owner-dispatched only. Never deletes audit events, task results or messages.
begin;

drop function if exists public.nexus_agent_registry_report(text);
drop function if exists public.nexus_owner_agent_decision(text,uuid,text,text,text);
drop function if exists public.nexus_bootstrap_owner_subject(text,text,text);

drop trigger if exists audit_events_immutable on nexus.audit_events;
drop function if exists nexus.audit_events_immutable();

drop function if exists public.nexus_evaluation_report_by_correlation(text,text);
drop function if exists public.nexus_task_evaluations(text,uuid);
drop function if exists public.nexus_record_task_evaluation(uuid,text,bigint,text,text,jsonb,text,text);
drop function if exists public.nexus_skill_catalog(text);
drop function if exists public.nexus_owner_scoped_platform_overview(text);

drop table if exists nexus.owner_subject_registry;
drop table if exists nexus.owner_bootstrap_grant;

delete from nexus.skills
where id in (
  '00000000-0000-4000-8000-000000000401','00000000-0000-4000-8000-000000000402',
  '00000000-0000-4000-8000-000000000403','00000000-0000-4000-8000-000000000404',
  '00000000-0000-4000-8000-000000000405','00000000-0000-4000-8000-000000000406',
  '00000000-0000-4000-8000-000000000407','00000000-0000-4000-8000-000000000408'
);

update nexus.agents
set capability_manifest = capability_manifest
  - 'directive_alias' - 'description' - 'allowed_tasks'
  - 'validation_status' - 'validation_evidence',
    updated_at = now()
where division_code ~ '^0[1-8]$';

commit;
