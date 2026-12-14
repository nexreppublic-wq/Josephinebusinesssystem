-- Owner Strategy Session V1 is an additive, campaign-independent advisory boundary.
-- It does not relax or mutate Campaign, Task, Approval, Handoff, or Meta READ contracts.
CREATE TABLE owner_strategy_sessions (
  session_id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  request_id uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
  request_message_id uuid NOT NULL REFERENCES messages(id) ON DELETE RESTRICT,
  owner_question text NOT NULL CHECK (btrim(owner_question) <> '' AND length(owner_question) <= 10000),
  working_language text NOT NULL CHECK (working_language IN ('zh', 'en')),
  business_currency text NOT NULL CHECK (business_currency ~ '^[A-Z]{3}$'),
  status text NOT NULL CHECK (status IN (
    'CREATED', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED',
    'UNKNOWN_PROVIDER_OUTCOME', 'CONVERTED'
  )),
  company_brain_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  company_brain_version_number integer NOT NULL CHECK (company_brain_version_number > 0),
  meta_snapshot_id uuid REFERENCES meta_performance_snapshots(snapshot_id) ON DELETE RESTRICT,
  final_contribution_id uuid,
  final_response_message_id uuid REFERENCES messages(id) ON DELETE RESTRICT,
  conversion_id uuid,
  context_digest_sha256 text NOT NULL CHECK (context_digest_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  completed_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT owner_strategy_sessions_request_unique UNIQUE (request_id),
  CONSTRAINT owner_strategy_sessions_request_message_unique UNIQUE (request_message_id),
  CONSTRAINT owner_strategy_sessions_success_check CHECK (
    status NOT IN ('SUCCEEDED', 'CONVERTED') OR
    (final_contribution_id IS NOT NULL AND final_response_message_id IS NOT NULL AND completed_at IS NOT NULL)
  ),
  CONSTRAINT owner_strategy_sessions_terminal_check CHECK (
    status NOT IN ('FAILED', 'UNKNOWN_PROVIDER_OUTCOME') OR completed_at IS NOT NULL
  ),
  CONSTRAINT owner_strategy_sessions_conversion_check CHECK (
    status <> 'CONVERTED' OR conversion_id IS NOT NULL
  )
);

CREATE TABLE owner_strategy_runs (
  run_id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  session_id uuid NOT NULL REFERENCES owner_strategy_sessions(session_id) ON DELETE RESTRICT,
  attempt integer NOT NULL CHECK (attempt > 0),
  trigger text NOT NULL CHECK (trigger IN ('INITIAL', 'HUMAN_RETRY')),
  status text NOT NULL CHECK (status IN (
    'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'UNKNOWN_PROVIDER_OUTCOME', 'CANCELLED'
  )),
  lease_owner text CHECK (lease_owner IS NULL OR btrim(lease_owner) <> ''),
  lease_expires_at timestamptz,
  context_digest_sha256 text NOT NULL CHECK (context_digest_sha256 ~ '^[a-f0-9]{64}$'),
  started_at timestamptz,
  finished_at timestamptz,
  error jsonb CHECK (error IS NULL OR jsonb_typeof(error) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT owner_strategy_runs_attempt_unique UNIQUE (session_id, attempt),
  CONSTRAINT owner_strategy_runs_lease_check CHECK (
    (lease_owner IS NULL AND lease_expires_at IS NULL) OR
    (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
  ),
  CONSTRAINT owner_strategy_runs_failure_error_check CHECK (
    status NOT IN ('FAILED', 'UNKNOWN_PROVIDER_OUTCOME') OR error IS NOT NULL
  ),
  CONSTRAINT owner_strategy_runs_finished_check CHECK (
    status NOT IN ('SUCCEEDED', 'FAILED', 'UNKNOWN_PROVIDER_OUTCOME', 'CANCELLED') OR finished_at IS NOT NULL
  )
);

CREATE TABLE owner_strategy_context_sources (
  source_id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  run_id uuid NOT NULL REFERENCES owner_strategy_runs(run_id) ON DELETE RESTRICT,
  source_type text NOT NULL CHECK (source_type IN (
    'OWNER_MESSAGE', 'COMPANY_BRAIN_VERSION', 'META_PERFORMANCE_SNAPSHOT',
    'CONVERSATION_MESSAGE', 'DEPLOYMENT_CONFIGURATION'
  )),
  source_reference text NOT NULL CHECK (btrim(source_reference) <> '' AND length(source_reference) <= 300),
  provenance text NOT NULL CHECK (btrim(provenance) <> '' AND length(provenance) <= 120),
  source_digest_sha256 text NOT NULL CHECK (source_digest_sha256 ~ '^[a-f0-9]{64}$'),
  captured_at timestamptz NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT owner_strategy_context_source_unique UNIQUE (run_id, source_type, source_reference)
);

CREATE TABLE owner_strategy_contributions (
  contribution_id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  run_id uuid NOT NULL REFERENCES owner_strategy_runs(run_id) ON DELETE RESTRICT,
  agent_id text NOT NULL REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  contribution_type text NOT NULL CHECK (contribution_type IN (
    'ADS_EVIDENCE', 'BRAND_DIRECTION', 'MARKETING_SYNTHESIS'
  )),
  status text NOT NULL CHECK (status IN (
    'PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'UNKNOWN_PROVIDER_OUTCOME'
  )),
  sequence integer NOT NULL CHECK (sequence >= 0),
  agent_package_version text NOT NULL CHECK (agent_package_version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)([-+].*)?$'),
  provider text CHECK (provider IS NULL OR btrim(provider) <> ''),
  model text CHECK (model IS NULL OR btrim(model) <> ''),
  provider_call_key text NOT NULL CHECK (btrim(provider_call_key) <> ''),
  usage_call_key text CHECK (usage_call_key IS NULL OR btrim(usage_call_key) <> ''),
  input_context_digest_sha256 text NOT NULL CHECK (input_context_digest_sha256 ~ '^[a-f0-9]{64}$'),
  output jsonb CHECK (output IS NULL OR jsonb_typeof(output) = 'object'),
  error jsonb CHECK (error IS NULL OR jsonb_typeof(error) = 'object'),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT owner_strategy_contribution_unique UNIQUE (run_id, agent_id, contribution_type),
  CONSTRAINT owner_strategy_provider_call_unique UNIQUE (provider_call_key),
  CONSTRAINT owner_strategy_contribution_agent_check CHECK (
    (contribution_type = 'ADS_EVIDENCE' AND agent_id = 'ads-specialist') OR
    (contribution_type = 'BRAND_DIRECTION' AND agent_id = 'brand-ambassador') OR
    (contribution_type = 'MARKETING_SYNTHESIS' AND agent_id = 'marketing-manager')
  ),
  CONSTRAINT owner_strategy_contribution_success_check CHECK (
    status <> 'SUCCEEDED' OR
    (output IS NOT NULL AND provider IS NOT NULL AND model IS NOT NULL AND finished_at IS NOT NULL)
  ),
  CONSTRAINT owner_strategy_contribution_error_check CHECK (
    status NOT IN ('FAILED', 'UNKNOWN_PROVIDER_OUTCOME') OR
    (error IS NOT NULL AND finished_at IS NOT NULL)
  )
);

CREATE TABLE owner_strategy_conversions (
  conversion_id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  session_id uuid NOT NULL REFERENCES owner_strategy_sessions(session_id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  final_answer_digest_sha256 text NOT NULL CHECK (final_answer_digest_sha256 ~ '^[a-f0-9]{64}$'),
  confirmed_by text NOT NULL CHECK (btrim(confirmed_by) <> ''),
  confirmed_at timestamptz NOT NULL,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  marketing_task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status = 'CREATED'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT owner_strategy_conversion_session_unique UNIQUE (session_id),
  CONSTRAINT owner_strategy_conversion_request_unique UNIQUE (request_id),
  CONSTRAINT owner_strategy_conversion_campaign_unique UNIQUE (campaign_id),
  CONSTRAINT owner_strategy_conversion_task_unique UNIQUE (marketing_task_id)
);

ALTER TABLE owner_strategy_sessions
  ADD CONSTRAINT owner_strategy_sessions_final_contribution_fk
  FOREIGN KEY (final_contribution_id)
  REFERENCES owner_strategy_contributions(contribution_id)
  ON DELETE RESTRICT;

ALTER TABLE owner_strategy_sessions
  ADD CONSTRAINT owner_strategy_sessions_conversion_fk
  FOREIGN KEY (conversion_id)
  REFERENCES owner_strategy_conversions(conversion_id)
  ON DELETE RESTRICT;

CREATE INDEX owner_strategy_sessions_conversation_created_idx
  ON owner_strategy_sessions(conversation_id, created_at DESC);
CREATE INDEX owner_strategy_sessions_status_updated_idx
  ON owner_strategy_sessions(status, updated_at DESC);
CREATE INDEX owner_strategy_sessions_meta_snapshot_idx
  ON owner_strategy_sessions(meta_snapshot_id) WHERE meta_snapshot_id IS NOT NULL;
CREATE INDEX owner_strategy_runs_status_lease_idx
  ON owner_strategy_runs(status, lease_expires_at);
CREATE INDEX owner_strategy_context_sources_run_type_idx
  ON owner_strategy_context_sources(run_id, source_type);
CREATE INDEX owner_strategy_contributions_run_sequence_idx
  ON owner_strategy_contributions(run_id, sequence);
