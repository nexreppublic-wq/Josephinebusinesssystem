CREATE TABLE company_brain_versions (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  company_brain_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE CASCADE,
  version_number integer NOT NULL CHECK (version_number > 0),
  status text NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  activated_at timestamptz,
  archived_at timestamptz,
  UNIQUE (company_brain_id, version_number),
  CHECK (status <> 'ACTIVE' OR activated_at IS NOT NULL),
  CHECK (status <> 'ARCHIVED' OR archived_at IS NOT NULL)
);

CREATE UNIQUE INDEX company_brain_versions_one_active
  ON company_brain_versions (company_brain_id)
  WHERE status = 'ACTIVE';

CREATE TABLE agent_run_context_traces (
  agent_run_id uuid PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  agent_id text NOT NULL REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  agent_package_version text NOT NULL CHECK (btrim(agent_package_version) <> ''),
  company_brain_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  company_brain_version_number integer NOT NULL CHECK (company_brain_version_number > 0),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  upstream_output_ids jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(upstream_output_ids) = 'array'),
  previous_output_id uuid REFERENCES agent_outputs(id) ON DELETE RESTRICT,
  human_feedback_approval_id uuid REFERENCES approvals(id) ON DELETE RESTRICT,
  provider_key text CHECK (provider_key IS NULL OR btrim(provider_key) <> ''),
  model_key text CHECK (model_key IS NULL OR btrim(model_key) <> ''),
  context_digest_sha256 text NOT NULL CHECK (context_digest_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL
);

CREATE INDEX agent_run_context_traces_brain_version_idx
  ON agent_run_context_traces (company_brain_version_id);

CREATE INDEX agent_run_context_traces_task_idx
  ON agent_run_context_traces (task_id, created_at);
