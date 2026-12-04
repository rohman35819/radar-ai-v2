BEGIN;

CREATE OR REPLACE FUNCTION public.nexus_get_task_status(
  p_owner_subject text,
  p_task_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, nexus
AS $$
  SELECT jsonb_build_object(
    'task_id', t.id,
    'task_type', t.task_type,
    'status', t.status,
    'attempt_count', t.attempt_count,
    'max_attempts', t.max_attempts,
    'output_ref', CASE WHEN t.status = 'succeeded' THEN t.output_ref ELSE NULL END,
    'created_at', t.created_at,
    'updated_at', t.updated_at
  )
  FROM nexus.tasks AS t
  WHERE t.id = p_task_id
    AND t.requested_by = p_owner_subject
    AND t.task_type = 'quant.analyze'
    AND p_owner_subject IS NOT NULL
    AND p_task_id IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.nexus_get_task_status(text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.nexus_get_task_status(text, uuid)
  TO service_role;

COMMENT ON FUNCTION public.nexus_get_task_status(text, uuid) IS
  'Service-role-only, owner-scoped read of one NEXUS task status; returns output_ref only after success.';

COMMIT;
