CREATE TABLE portable_company_brain_imports (
  id uuid PRIMARY KEY,
  company_brain_id uuid NOT NULL REFERENCES company_brains(id) ON DELETE RESTRICT,
  company_brain_version_id uuid NOT NULL UNIQUE REFERENCES company_brain_versions(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL,
  package_id uuid NOT NULL UNIQUE,
  package_digest text NOT NULL CHECK (package_digest ~ '^[0-9a-f]{64}$'),
  brain_revision text NOT NULL CHECK (btrim(brain_revision) <> ''),
  contract_version text NOT NULL CHECK (contract_version = '1.0.0'),
  producer_schema_version text NOT NULL CHECK (btrim(producer_schema_version) <> ''),
  stage_status text NOT NULL CHECK (stage_status = 'DRAFT_STAGED'),
  source_snapshot jsonb NOT NULL CHECK (jsonb_typeof(source_snapshot) = 'object'),
  mapping_result jsonb NOT NULL CHECK (jsonb_typeof(mapping_result) = 'object'),
  findings jsonb NOT NULL CHECK (jsonb_typeof(findings) = 'array'),
  imported_at timestamptz NOT NULL,
  UNIQUE (company_id, brain_revision),
  CHECK (company_id = company_brain_id)
);

CREATE INDEX portable_company_brain_imports_company_idx
  ON portable_company_brain_imports (company_id, imported_at);

CREATE FUNCTION prevent_portable_company_brain_import_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Portable Company Brain import provenance is immutable';
END;
$$;

CREATE TRIGGER portable_company_brain_imports_immutable
BEFORE UPDATE OR DELETE ON portable_company_brain_imports
FOR EACH ROW
EXECUTE FUNCTION prevent_portable_company_brain_import_mutation();
