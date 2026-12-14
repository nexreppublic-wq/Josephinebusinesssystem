ALTER TABLE portable_company_brain_imports
  ADD CONSTRAINT portable_company_brain_imports_review_binding_unique
  UNIQUE (id, company_id, package_id, package_digest, company_brain_version_id);

ALTER TABLE company_brain_versions
  ADD CONSTRAINT company_brain_versions_review_binding_unique
  UNIQUE (id, company_brain_id);

CREATE TABLE portable_company_brain_review_targets (
  id uuid PRIMARY KEY,
  import_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES meta_workspaces(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL,
  package_id uuid NOT NULL,
  package_digest text NOT NULL CHECK (package_digest ~ '^[0-9a-f]{64}$'),
  company_brain_version_id uuid NOT NULL,
  draft_digest text NOT NULL CHECK (draft_digest ~ '^[0-9a-f]{64}$'),
  findings_snapshot jsonb NOT NULL CHECK (jsonb_typeof(findings_snapshot) = 'array'),
  findings_digest text NOT NULL CHECK (findings_digest ~ '^[0-9a-f]{64}$'),
  opened_by text NOT NULL CHECK (btrim(opened_by) <> '' AND length(opened_by) <= 200),
  opened_at timestamptz NOT NULL,
  CONSTRAINT portable_company_brain_review_target_import_fk
    FOREIGN KEY (import_id, company_id, package_id, package_digest, company_brain_version_id)
    REFERENCES portable_company_brain_imports
      (id, company_id, package_id, package_digest, company_brain_version_id)
    ON DELETE RESTRICT,
  CONSTRAINT portable_company_brain_review_target_version_fk
    FOREIGN KEY (company_brain_version_id, company_id)
    REFERENCES company_brain_versions (id, company_brain_id)
    ON DELETE RESTRICT,
  CONSTRAINT portable_company_brain_review_target_binding_unique
    UNIQUE (id, workspace_id, company_id, package_id, package_digest,
      company_brain_version_id, draft_digest, findings_digest)
);

CREATE INDEX portable_company_brain_review_targets_version_idx
  ON portable_company_brain_review_targets (company_brain_version_id, opened_at);

CREATE TABLE portable_company_brain_review_decisions (
  id uuid PRIMARY KEY,
  review_target_id uuid NOT NULL UNIQUE,
  workspace_id uuid NOT NULL,
  company_id uuid NOT NULL,
  package_id uuid NOT NULL,
  package_digest text NOT NULL CHECK (package_digest ~ '^[0-9a-f]{64}$'),
  company_brain_version_id uuid NOT NULL,
  draft_digest text NOT NULL CHECK (draft_digest ~ '^[0-9a-f]{64}$'),
  findings_digest text NOT NULL CHECK (findings_digest ~ '^[0-9a-f]{64}$'),
  reviewer text NOT NULL CHECK (btrim(reviewer) <> '' AND length(reviewer) <= 200),
  decision text NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
  reviewed_at timestamptz NOT NULL,
  CONSTRAINT portable_company_brain_review_decision_target_fk
    FOREIGN KEY (review_target_id, workspace_id, company_id, package_id, package_digest,
      company_brain_version_id, draft_digest, findings_digest)
    REFERENCES portable_company_brain_review_targets
      (id, workspace_id, company_id, package_id, package_digest,
       company_brain_version_id, draft_digest, findings_digest)
    ON DELETE RESTRICT
);

CREATE INDEX portable_company_brain_review_decisions_version_idx
  ON portable_company_brain_review_decisions (company_brain_version_id, reviewed_at);

CREATE FUNCTION prevent_portable_company_brain_review_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Portable Company Brain Human Review evidence is immutable';
END;
$$;

CREATE TRIGGER portable_company_brain_review_targets_immutable
BEFORE UPDATE OR DELETE ON portable_company_brain_review_targets
FOR EACH ROW
EXECUTE FUNCTION prevent_portable_company_brain_review_mutation();

CREATE TRIGGER portable_company_brain_review_decisions_immutable
BEFORE UPDATE OR DELETE ON portable_company_brain_review_decisions
FOR EACH ROW
EXECUTE FUNCTION prevent_portable_company_brain_review_mutation();
