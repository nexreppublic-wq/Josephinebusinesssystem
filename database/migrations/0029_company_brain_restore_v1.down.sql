DROP TRIGGER IF EXISTS portable_company_brain_restorations_immutable
  ON portable_company_brain_restorations;
DROP TRIGGER IF EXISTS portable_company_brain_restore_decisions_immutable
  ON portable_company_brain_restore_decisions;
DROP TRIGGER IF EXISTS portable_company_brain_restore_targets_immutable
  ON portable_company_brain_restore_targets;
DROP TABLE IF EXISTS portable_company_brain_restorations;
DROP TABLE IF EXISTS portable_company_brain_restore_decisions;
DROP TABLE IF EXISTS portable_company_brain_restore_targets;
DROP FUNCTION IF EXISTS prevent_portable_company_brain_restore_mutation();
