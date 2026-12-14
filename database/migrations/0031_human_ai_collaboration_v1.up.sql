CREATE TABLE agent_working_preference_proposals (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  source_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  scope text NOT NULL CHECK (scope IN ('GLOBAL','MARKETING','BRAND','ADS','SALES','WORKFLOW')),
  agent_id text REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  workflow_context text,
  instruction text NOT NULL CHECK (btrim(instruction) <> ''),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','CONFIRMED','REJECTED')),
  proposed_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by text,
  CHECK ((status='PENDING' AND decided_at IS NULL AND decided_by IS NULL)
    OR (status<>'PENDING' AND decided_at IS NOT NULL AND decided_by IS NOT NULL)),
  UNIQUE (source_message_id)
);

CREATE INDEX agent_working_preference_proposals_company_idx
  ON agent_working_preference_proposals(company_id, status, proposed_at DESC);

CREATE TABLE agent_working_preferences (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL
);

CREATE INDEX agent_working_preferences_company_idx
  ON agent_working_preferences(company_id, created_at DESC);

CREATE TABLE agent_working_preference_versions (
  id uuid PRIMARY KEY,
  preference_id uuid NOT NULL REFERENCES agent_working_preferences(id) ON DELETE CASCADE,
  version_number integer NOT NULL CHECK (version_number > 0),
  scope text NOT NULL CHECK (scope IN ('GLOBAL','MARKETING','BRAND','ADS','SALES','WORKFLOW')),
  agent_id text REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  workflow_context text,
  instruction text NOT NULL CHECK (btrim(instruction) <> ''),
  status text NOT NULL CHECK (status IN ('ACTIVE','DISABLED','DELETED')),
  confirmed_by text NOT NULL CHECK (btrim(confirmed_by) <> ''),
  confirmation_reason text NOT NULL CHECK (btrim(confirmation_reason) <> ''),
  source_proposal_id uuid REFERENCES agent_working_preference_proposals(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (preference_id, version_number)
);

CREATE INDEX agent_working_preference_versions_latest_idx
  ON agent_working_preference_versions(preference_id, version_number DESC);

CREATE FUNCTION prevent_working_preference_version_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Working preference versions are immutable';
END;
$$;

CREATE TRIGGER agent_working_preference_versions_immutable
BEFORE UPDATE OR DELETE ON agent_working_preference_versions
FOR EACH ROW EXECUTE FUNCTION prevent_working_preference_version_mutation();
