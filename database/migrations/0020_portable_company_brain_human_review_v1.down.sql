DROP TRIGGER IF EXISTS portable_company_brain_review_decisions_immutable
  ON portable_company_brain_review_decisions;
DROP TRIGGER IF EXISTS portable_company_brain_review_targets_immutable
  ON portable_company_brain_review_targets;
DROP TABLE IF EXISTS portable_company_brain_review_decisions;
DROP TABLE IF EXISTS portable_company_brain_review_targets;
DROP FUNCTION IF EXISTS prevent_portable_company_brain_review_mutation();
ALTER TABLE company_brain_versions
  DROP CONSTRAINT IF EXISTS company_brain_versions_review_binding_unique;
ALTER TABLE portable_company_brain_imports
  DROP CONSTRAINT IF EXISTS portable_company_brain_imports_review_binding_unique;
