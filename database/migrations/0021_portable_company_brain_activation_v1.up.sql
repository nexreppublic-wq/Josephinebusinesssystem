CREATE TABLE portable_company_brain_activations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES meta_workspaces(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  package_id uuid NOT NULL,
  package_digest text NOT NULL CHECK (package_digest ~ '^[0-9a-f]{64}$'),
  brain_version_id uuid NOT NULL UNIQUE REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  brain_digest text NOT NULL CHECK (brain_digest ~ '^[0-9a-f]{64}$'),
  findings_digest text NOT NULL CHECK (findings_digest ~ '^[0-9a-f]{64}$'),
  review_target_id uuid NOT NULL UNIQUE REFERENCES portable_company_brain_review_targets(id) ON DELETE RESTRICT,
  review_decision_id uuid NOT NULL UNIQUE REFERENCES portable_company_brain_review_decisions(id) ON DELETE RESTRICT,
  reviewer text NOT NULL CHECK (btrim(reviewer) <> '' AND length(reviewer) <= 200),
  reviewed_at timestamptz NOT NULL,
  activated_by text NOT NULL CHECK (btrim(activated_by) <> '' AND length(activated_by) <= 200),
  activated_at timestamptz NOT NULL,
  previous_active_version_id uuid REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  resulting_active_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  CHECK (resulting_active_version_id = brain_version_id),
  CHECK (previous_active_version_id IS NULL OR previous_active_version_id <> brain_version_id)
);

CREATE INDEX portable_company_brain_activations_company_idx
  ON portable_company_brain_activations (company_id, activated_at);

CREATE FUNCTION prevent_portable_company_brain_activation_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Portable Company Brain activation evidence is immutable';
END;
$$;

CREATE TRIGGER portable_company_brain_activations_immutable
BEFORE UPDATE OR DELETE ON portable_company_brain_activations
FOR EACH ROW
EXECUTE FUNCTION prevent_portable_company_brain_activation_mutation();
