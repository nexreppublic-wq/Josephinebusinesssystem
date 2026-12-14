CREATE TABLE portable_company_brain_restore_targets (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES meta_workspaces(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  source_brain_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  current_active_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  source_package_id uuid NOT NULL,
  source_package_digest text NOT NULL CHECK (source_package_digest ~ '^[0-9a-f]{64}$'),
  source_brain_digest text NOT NULL CHECK (source_brain_digest ~ '^[0-9a-f]{64}$'),
  findings_digest text NOT NULL CHECK (findings_digest ~ '^[0-9a-f]{64}$'),
  opened_by text NOT NULL CHECK (btrim(opened_by) <> '' AND length(opened_by) <= 200),
  opened_at timestamptz NOT NULL,
  CHECK (source_brain_version_id <> current_active_version_id),
  UNIQUE (id, workspace_id, company_id, source_brain_version_id,
    current_active_version_id, source_package_id, source_package_digest,
    source_brain_digest, findings_digest)
);

CREATE INDEX portable_company_brain_restore_targets_company_idx
  ON portable_company_brain_restore_targets (company_id, opened_at);

CREATE TABLE portable_company_brain_restore_decisions (
  id uuid PRIMARY KEY,
  restore_target_id uuid NOT NULL UNIQUE,
  workspace_id uuid NOT NULL,
  company_id uuid NOT NULL,
  source_brain_version_id uuid NOT NULL,
  current_active_version_id uuid NOT NULL,
  source_package_id uuid NOT NULL,
  source_package_digest text NOT NULL CHECK (source_package_digest ~ '^[0-9a-f]{64}$'),
  source_brain_digest text NOT NULL CHECK (source_brain_digest ~ '^[0-9a-f]{64}$'),
  findings_digest text NOT NULL CHECK (findings_digest ~ '^[0-9a-f]{64}$'),
  reviewer text NOT NULL CHECK (btrim(reviewer) <> '' AND length(reviewer) <= 200),
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
  reviewed_at timestamptz NOT NULL,
  FOREIGN KEY (restore_target_id, workspace_id, company_id, source_brain_version_id,
    current_active_version_id, source_package_id, source_package_digest,
    source_brain_digest, findings_digest)
  REFERENCES portable_company_brain_restore_targets
    (id, workspace_id, company_id, source_brain_version_id,
     current_active_version_id, source_package_id, source_package_digest,
     source_brain_digest, findings_digest)
  ON DELETE RESTRICT
);

CREATE TABLE portable_company_brain_restorations (
  id uuid PRIMARY KEY,
  restore_target_id uuid NOT NULL UNIQUE REFERENCES portable_company_brain_restore_targets(id) ON DELETE RESTRICT,
  restore_decision_id uuid NOT NULL UNIQUE REFERENCES portable_company_brain_restore_decisions(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL REFERENCES meta_workspaces(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  previous_active_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  resulting_active_version_id uuid NOT NULL REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  source_package_id uuid NOT NULL,
  source_package_digest text NOT NULL CHECK (source_package_digest ~ '^[0-9a-f]{64}$'),
  source_brain_digest text NOT NULL CHECK (source_brain_digest ~ '^[0-9a-f]{64}$'),
  restored_by text NOT NULL CHECK (btrim(restored_by) <> '' AND length(restored_by) <= 200),
  restored_at timestamptz NOT NULL,
  CHECK (previous_active_version_id <> resulting_active_version_id)
);

CREATE INDEX portable_company_brain_restorations_company_idx
  ON portable_company_brain_restorations (company_id, restored_at);

CREATE FUNCTION prevent_portable_company_brain_restore_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Portable Company Brain restore evidence is immutable';
END;
$$;

CREATE TRIGGER portable_company_brain_restore_targets_immutable
BEFORE UPDATE OR DELETE ON portable_company_brain_restore_targets
FOR EACH ROW EXECUTE FUNCTION prevent_portable_company_brain_restore_mutation();

CREATE TRIGGER portable_company_brain_restore_decisions_immutable
BEFORE UPDATE OR DELETE ON portable_company_brain_restore_decisions
FOR EACH ROW EXECUTE FUNCTION prevent_portable_company_brain_restore_mutation();

CREATE TRIGGER portable_company_brain_restorations_immutable
BEFORE UPDATE OR DELETE ON portable_company_brain_restorations
FOR EACH ROW EXECUTE FUNCTION prevent_portable_company_brain_restore_mutation();
