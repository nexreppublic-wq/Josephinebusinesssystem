DROP TRIGGER IF EXISTS portable_company_brain_activations_immutable
  ON portable_company_brain_activations;
DROP TABLE IF EXISTS portable_company_brain_activations;
DROP FUNCTION IF EXISTS prevent_portable_company_brain_activation_mutation();
