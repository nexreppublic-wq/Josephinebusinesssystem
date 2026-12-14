CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  checksum_sha256 text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE company_brains (
  id uuid PRIMARY KEY,
  singleton_key boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton_key),
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  default_locale text NOT NULL CHECK (btrim(default_locale) <> ''),
  default_timezone text NOT NULL CHECK (btrim(default_timezone) <> ''),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (updated_at >= created_at)
);

CREATE TABLE agent_registry (
  agent_id text PRIMARY KEY CHECK (agent_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  package_version text NOT NULL CHECK (btrim(package_version) <> ''),
  manifest_schema_version text NOT NULL CHECK (manifest_schema_version = '1.0.0'),
  package_path text NOT NULL CHECK (
    btrim(package_path) <> ''
    AND left(package_path, 1) NOT IN ('/', '\\')
    AND position(':' in package_path) = 0
    AND position('..' in package_path) = 0
  ),
  status text NOT NULL CHECK (status IN ('LIVE', 'NOT_INSTALLED', 'DISABLED')),
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(capabilities) = 'array'),
  installed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (status <> 'NOT_INSTALLED' OR installed_at IS NULL),
  CHECK (agent_id <> 'sales-consultant' OR status = 'NOT_INSTALLED')
);

CREATE TABLE campaigns (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  company_brain_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> ''),
  objective text NOT NULL CHECK (btrim(objective) <> ''),
  status text NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED')),
  current_stage_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (updated_at >= created_at)
);

CREATE TABLE campaign_stages (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  stage_key text NOT NULL CHECK (stage_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  kind text NOT NULL CHECK (kind IN ('WORK', 'HUMAN_APPROVAL', 'HANDOFF', 'SALES')),
  position integer NOT NULL CHECK (position >= 0),
  status text NOT NULL CHECK (status IN (
    'PENDING', 'READY', 'IN_PROGRESS', 'BLOCKED', 'AWAITING_APPROVAL',
    'APPROVED', 'COMPLETED', 'CANCELLED', 'NOT_AVAILABLE'
  )),
  assigned_agent_id text REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  requires_approval boolean NOT NULL,
  started_at timestamptz,
  completed_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (campaign_id, stage_key),
  UNIQUE (campaign_id, position),
  UNIQUE (id, campaign_id),
  CHECK (updated_at >= created_at),
  CHECK (status <> 'COMPLETED' OR completed_at IS NOT NULL)
);

ALTER TABLE campaigns
  ADD CONSTRAINT campaigns_current_stage_fk
  FOREIGN KEY (current_stage_id, id)
  REFERENCES campaign_stages(id, campaign_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE asset_references (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  campaign_id uuid REFERENCES campaigns(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT', 'OTHER')),
  storage_adapter text NOT NULL CHECK (btrim(storage_adapter) <> ''),
  object_key text NOT NULL CHECK (
    btrim(object_key) <> ''
    AND left(object_key, 1) NOT IN ('/', '\\')
    AND position(':' in object_key) = 0
    AND position('..' in object_key) = 0
  ),
  media_type text NOT NULL CHECK (btrim(media_type) <> ''),
  byte_size bigint CHECK (byte_size IS NULL OR byte_size >= 0),
  checksum_sha256 text CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[a-f0-9]{64}$'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  UNIQUE (storage_adapter, object_key)
);

CREATE TABLE company_brain_entries (
  id uuid PRIMARY KEY,
  company_brain_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE CASCADE,
  entry_key text NOT NULL CHECK (btrim(entry_key) <> ''),
  category text NOT NULL CHECK (btrim(category) <> ''),
  title text NOT NULL CHECK (btrim(title) <> ''),
  content text NOT NULL CHECK (content <> ''),
  tags jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tags) = 'array'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (company_brain_id, entry_key),
  CHECK (updated_at >= created_at)
);

CREATE TABLE company_brain_entry_assets (
  company_brain_entry_id uuid NOT NULL REFERENCES company_brain_entries(id) ON DELETE CASCADE,
  asset_reference_id uuid NOT NULL REFERENCES asset_references(id) ON DELETE CASCADE,
  PRIMARY KEY (company_brain_entry_id, asset_reference_id)
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  campaign_stage_id uuid REFERENCES campaign_stages(id) ON DELETE SET NULL,
  assigned_agent_id text REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (btrim(title) <> ''),
  description text,
  status text NOT NULL CHECK (status IN (
    'TODO', 'READY', 'IN_PROGRESS', 'BLOCKED', 'AWAITING_APPROVAL', 'COMPLETED', 'CANCELLED'
  )),
  priority text NOT NULL CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  input jsonb NOT NULL,
  due_at timestamptz,
  completed_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (updated_at >= created_at),
  CHECK (status <> 'COMPLETED' OR completed_at IS NOT NULL)
);

CREATE TABLE agent_runs (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  agent_id text NOT NULL REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  attempt integer NOT NULL CHECK (attempt > 0),
  idempotency_key text NOT NULL CHECK (btrim(idempotency_key) <> ''),
  input jsonb NOT NULL,
  context_reference text,
  started_at timestamptz,
  finished_at timestamptz,
  error jsonb CHECK (error IS NULL OR jsonb_typeof(error) = 'object'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  UNIQUE (agent_id, idempotency_key),
  CHECK (status NOT IN ('RUNNING', 'SUCCEEDED', 'FAILED') OR started_at IS NOT NULL),
  CHECK (status NOT IN ('SUCCEEDED', 'FAILED', 'CANCELLED') OR finished_at IS NOT NULL),
  CHECK (status <> 'FAILED' OR error IS NOT NULL),
  CHECK (status = 'FAILED' OR error IS NULL)
);

CREATE TABLE agent_outputs (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  agent_run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  agent_id text NOT NULL REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  output_type text NOT NULL CHECK (output_type ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  payload jsonb NOT NULL,
  summary text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL
);

CREATE TABLE agent_output_assets (
  agent_output_id uuid NOT NULL REFERENCES agent_outputs(id) ON DELETE CASCADE,
  asset_reference_id uuid NOT NULL REFERENCES asset_references(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_output_id, asset_reference_id)
);

CREATE TABLE approvals (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN (
    'CAMPAIGN', 'CAMPAIGN_STAGE', 'TASK', 'AGENT_OUTPUT', 'HANDOFF'
  )),
  subject_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by jsonb NOT NULL CHECK (jsonb_typeof(requested_by) = 'object'),
  requested_at timestamptz NOT NULL,
  decided_by jsonb CHECK (decided_by IS NULL OR jsonb_typeof(decided_by) = 'object'),
  decided_at timestamptz,
  decision_note text,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  CHECK (status <> 'PENDING' OR (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (status NOT IN ('APPROVED', 'REJECTED') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);

CREATE TABLE handoffs (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  campaign_stage_id uuid REFERENCES campaign_stages(id) ON DELETE SET NULL,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  from_agent_id text NOT NULL REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  to_agent_id text NOT NULL REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  source_agent_output_id uuid REFERENCES agent_outputs(id) ON DELETE SET NULL,
  approval_id uuid REFERENCES approvals(id) ON DELETE RESTRICT,
  contract_name text NOT NULL CHECK (contract_name ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  contract_version text NOT NULL CHECK (btrim(contract_version) <> ''),
  payload jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'COMPLETED', 'CANCELLED')),
  accepted_at timestamptz,
  completed_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  CHECK (from_agent_id <> to_agent_id),
  CHECK (status NOT IN ('ACCEPTED', 'COMPLETED') OR accepted_at IS NOT NULL),
  CHECK (status <> 'COMPLETED' OR completed_at IS NOT NULL)
);

CREATE TABLE conversations (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  campaign_id uuid REFERENCES campaigns(id) ON DELETE CASCADE,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  title text,
  status text NOT NULL CHECK (status IN ('OPEN', 'CLOSED', 'ARCHIVED')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (updated_at >= created_at)
);

CREATE TABLE messages (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_type text NOT NULL CHECK (sender_type IN ('HUMAN', 'AGENT', 'SYSTEM')),
  sender_id text,
  content text NOT NULL CHECK (content <> ''),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL
);

CREATE TABLE message_assets (
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  asset_reference_id uuid NOT NULL REFERENCES asset_references(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, asset_reference_id)
);

CREATE TABLE activity_events (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  aggregate_type text NOT NULL CHECK (btrim(aggregate_type) <> ''),
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL CHECK (btrim(event_type) <> ''),
  actor jsonb NOT NULL CHECK (jsonb_typeof(actor) = 'object'),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz NOT NULL
);

CREATE INDEX campaigns_company_brain_idx ON campaigns(company_brain_id);
CREATE INDEX campaign_stages_campaign_idx ON campaign_stages(campaign_id, position);
CREATE INDEX tasks_campaign_idx ON tasks(campaign_id, status);
CREATE INDEX agent_runs_task_idx ON agent_runs(task_id, created_at);
CREATE INDEX agent_outputs_run_idx ON agent_outputs(agent_run_id, created_at);
CREATE INDEX approvals_campaign_status_idx ON approvals(campaign_id, status);
CREATE INDEX handoffs_campaign_status_idx ON handoffs(campaign_id, status);
CREATE INDEX conversations_campaign_idx ON conversations(campaign_id, updated_at);
CREATE INDEX messages_conversation_idx ON messages(conversation_id, created_at);
CREATE INDEX activity_events_aggregate_idx ON activity_events(aggregate_type, aggregate_id, occurred_at);

