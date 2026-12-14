CREATE TABLE sales_workflow_versions (
  workflow_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL CHECK (btrim(name) <> ''),
  source text NOT NULL CHECK (source IN ('CUSTOM')),
  status text NOT NULL CHECK (status IN ('DRAFT','PREVIEWED','HUMAN_APPROVED','ACTIVE','SUPERSEDED')),
  natural_language_intent text NOT NULL CHECK (btrim(natural_language_intent) <> ''),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  source_company_brain_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  source_company_brain_digest text NOT NULL CHECK (source_company_brain_digest ~ '^[0-9a-f]{64}$'),
  configuration_digest text NOT NULL CHECK (configuration_digest ~ '^[0-9a-f]{64}$'),
  created_by text NOT NULL CHECK (btrim(created_by) <> ''),
  created_at timestamptz NOT NULL,
  previewed_at timestamptz,
  approved_at timestamptz,
  activated_at timestamptz,
  superseded_at timestamptz,
  UNIQUE (company_id, version),
  CHECK (status <> 'PREVIEWED' OR previewed_at IS NOT NULL),
  CHECK (status <> 'HUMAN_APPROVED' OR (previewed_at IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK (status <> 'ACTIVE' OR (previewed_at IS NOT NULL AND approved_at IS NOT NULL AND activated_at IS NOT NULL)),
  CHECK (status <> 'SUPERSEDED' OR superseded_at IS NOT NULL)
);

CREATE UNIQUE INDEX sales_workflow_versions_one_active_custom
  ON sales_workflow_versions(company_id)
  WHERE status = 'ACTIVE';

CREATE INDEX sales_workflow_versions_history_idx
  ON sales_workflow_versions(company_id, version DESC);

CREATE TABLE sales_workflow_approval_events (
  approval_event_id uuid PRIMARY KEY,
  workflow_id uuid NOT NULL REFERENCES sales_workflow_versions(workflow_id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  workflow_version integer NOT NULL,
  configuration_digest text NOT NULL CHECK (configuration_digest ~ '^[0-9a-f]{64}$'),
  reviewer_id text NOT NULL CHECK (btrim(reviewer_id) <> ''),
  reviewer_authority text NOT NULL CHECK (reviewer_authority = 'WORKSPACE_OWNER'),
  decision text NOT NULL CHECK (decision = 'APPROVED'),
  note text NOT NULL DEFAULT '',
  approved_at timestamptz NOT NULL,
  UNIQUE (workflow_id),
  FOREIGN KEY (company_id, workflow_version)
    REFERENCES sales_workflow_versions(company_id, version) ON DELETE RESTRICT
);

CREATE TABLE sales_workflow_activation_events (
  activation_event_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('ACTIVATE_CUSTOM','RESET_TO_COMPANY_BRAIN_DEFAULT')),
  workflow_id uuid REFERENCES sales_workflow_versions(workflow_id) ON DELETE RESTRICT,
  workflow_version integer,
  configuration_digest text NOT NULL CHECK (configuration_digest ~ '^[0-9a-f]{64}$'),
  source_company_brain_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  actor_id text NOT NULL CHECK (btrim(actor_id) <> ''),
  actor_authority text NOT NULL CHECK (actor_authority = 'WORKSPACE_OWNER'),
  activated_at timestamptz NOT NULL,
  CHECK (
    (action = 'ACTIVATE_CUSTOM' AND workflow_id IS NOT NULL AND workflow_version IS NOT NULL)
    OR
    (action = 'RESET_TO_COMPANY_BRAIN_DEFAULT' AND workflow_id IS NULL AND workflow_version IS NULL)
  )
);

CREATE INDEX sales_workflow_activation_events_company_idx
  ON sales_workflow_activation_events(company_id, activated_at DESC);

CREATE FUNCTION prevent_sales_workflow_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Sales workflow approval and activation evidence is immutable';
END;
$$;

CREATE TRIGGER sales_workflow_approval_events_immutable
BEFORE UPDATE OR DELETE ON sales_workflow_approval_events
FOR EACH ROW EXECUTE FUNCTION prevent_sales_workflow_audit_mutation();

CREATE TRIGGER sales_workflow_activation_events_immutable
BEFORE UPDATE OR DELETE ON sales_workflow_activation_events
FOR EACH ROW EXECUTE FUNCTION prevent_sales_workflow_audit_mutation();
