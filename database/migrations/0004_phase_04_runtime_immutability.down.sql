DROP TRIGGER IF EXISTS agent_run_context_traces_immutable ON agent_run_context_traces;
DROP FUNCTION IF EXISTS prevent_agent_run_context_trace_mutation();
DROP TRIGGER IF EXISTS company_brain_versions_immutable_snapshot ON company_brain_versions;
DROP FUNCTION IF EXISTS prevent_company_brain_version_snapshot_mutation();
