CREATE TABLE sales_workflow_executions (
  execution_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  external_contact_id text NOT NULL CHECK (btrim(external_contact_id) <> ''),
  workflow_source text NOT NULL CHECK (workflow_source IN ('COMPANY_BRAIN_DEFAULT','CUSTOM')),
  workflow_id text NOT NULL CHECK (btrim(workflow_id) <> ''),
  workflow_version integer,
  workflow_name text NOT NULL CHECK (btrim(workflow_name) <> ''),
  workflow_configuration_digest text NOT NULL CHECK (workflow_configuration_digest ~ '^[0-9a-f]{64}$'),
  source_company_brain_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  source_company_brain_digest text NOT NULL CHECK (source_company_brain_digest ~ '^[0-9a-f]{64}$'),
  execution_plan jsonb NOT NULL CHECK (jsonb_typeof(execution_plan) = 'object'),
  current_step_id text NOT NULL CHECK (btrim(current_step_id) <> ''),
  last_transition text NOT NULL CHECK (btrim(last_transition) <> ''),
  next_expected_action text NOT NULL CHECK (btrim(next_expected_action) <> ''),
  owner_mode text NOT NULL CHECK (owner_mode IN ('AI','WAITING_HUMAN','HUMAN')),
  status text NOT NULL CHECK (status IN ('RUNNING','WAITING_FOR_CUSTOMER','WAITING_HUMAN','HUMAN_OWNED','COMPLETED','FAILED_CLOSED')),
  lead_status text NOT NULL CHECK (btrim(lead_status) <> ''),
  next_action text,
  handoff_state jsonb,
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  revision integer NOT NULL CHECK (revision >= 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (company_id, external_contact_id)
);

CREATE INDEX sales_workflow_executions_company_idx
  ON sales_workflow_executions(company_id, updated_at DESC);

-- A time-bounded Human confirmation of the ACTIVE Company Brain availability
-- fact. The schedule itself remains in Company Brain; this table stores only
-- its immutable digest and approval binding so Workflow does not become a
-- second source of business truth.
CREATE TABLE sales_current_availability_authorities (
  authority_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  source_company_brain_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  source_company_brain_digest text NOT NULL CHECK (source_company_brain_digest ~ '^[0-9a-f]{64}$'),
  source_reference text NOT NULL CHECK (btrim(source_reference) <> ''),
  availability_value_digest text NOT NULL CHECK (availability_value_digest ~ '^[0-9a-f]{64}$'),
  approved_by text NOT NULL CHECK (btrim(approved_by) <> ''),
  approval_reason text NOT NULL CHECK (btrim(approval_reason) <> ''),
  approved_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > approved_at)
);

CREATE INDEX sales_current_availability_authorities_lookup_idx
  ON sales_current_availability_authorities(company_id, approved_at DESC);

CREATE TABLE sales_workflow_transition_events (
  transition_event_id uuid PRIMARY KEY,
  execution_id uuid NOT NULL REFERENCES sales_workflow_executions(execution_id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  sequence integer NOT NULL CHECK (sequence > 0),
  event_type text NOT NULL CHECK (btrim(event_type) <> ''),
  from_step_id text,
  to_step_id text,
  condition text NOT NULL CHECK (btrim(condition) <> ''),
  owner_before text NOT NULL CHECK (owner_before IN ('AI','WAITING_HUMAN','HUMAN')),
  owner_after text NOT NULL CHECK (owner_after IN ('AI','WAITING_HUMAN','HUMAN')),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  occurred_at timestamptz NOT NULL,
  UNIQUE (execution_id, sequence)
);

CREATE INDEX sales_workflow_transition_events_execution_idx
  ON sales_workflow_transition_events(execution_id, sequence);

CREATE FUNCTION prevent_sales_workflow_transition_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Sales workflow transition evidence is immutable';
END;
$$;

CREATE TRIGGER sales_workflow_transition_events_immutable
BEFORE UPDATE OR DELETE ON sales_workflow_transition_events
FOR EACH ROW EXECUTE FUNCTION prevent_sales_workflow_transition_event_mutation();

CREATE FUNCTION prevent_sales_current_availability_authority_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Sales current availability authority evidence is immutable';
END;
$$;

CREATE TRIGGER sales_current_availability_authorities_immutable
BEFORE UPDATE OR DELETE ON sales_current_availability_authorities
FOR EACH ROW EXECUTE FUNCTION prevent_sales_current_availability_authority_mutation();
