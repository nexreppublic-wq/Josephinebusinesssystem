CREATE FUNCTION prevent_company_brain_version_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.schema_version IS DISTINCT FROM OLD.schema_version
    OR NEW.company_brain_id IS DISTINCT FROM OLD.company_brain_id
    OR NEW.version_number IS DISTINCT FROM OLD.version_number
    OR NEW.content IS DISTINCT FROM OLD.content
    OR NEW.checksum_sha256 IS DISTINCT FROM OLD.checksum_sha256
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Company Brain version snapshots are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER company_brain_versions_immutable_snapshot
BEFORE UPDATE ON company_brain_versions
FOR EACH ROW
EXECUTE FUNCTION prevent_company_brain_version_snapshot_mutation();

CREATE FUNCTION prevent_agent_run_context_trace_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Agent Run context traces are immutable';
END;
$$;

CREATE TRIGGER agent_run_context_traces_immutable
BEFORE UPDATE ON agent_run_context_traces
FOR EACH ROW
EXECUTE FUNCTION prevent_agent_run_context_trace_mutation();
