do $$
begin
  if (select count(*) from nexus.audit_events where correlation_id='monitoring-restart-proof'
      and action='monitoring.restart.probe' and outcome='success') <> 1 then
    raise exception 'audit event did not survive PostgreSQL restart';
  end if;
end;
$$;
