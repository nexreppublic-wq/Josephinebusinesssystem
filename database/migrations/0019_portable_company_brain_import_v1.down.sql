DROP TRIGGER IF EXISTS portable_company_brain_imports_immutable ON portable_company_brain_imports;
DROP FUNCTION IF EXISTS prevent_portable_company_brain_import_mutation();
DROP TABLE IF EXISTS portable_company_brain_imports;
