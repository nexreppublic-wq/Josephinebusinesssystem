DROP TRIGGER IF EXISTS sales_workflow_activation_events_immutable ON sales_workflow_activation_events;
DROP TRIGGER IF EXISTS sales_workflow_approval_events_immutable ON sales_workflow_approval_events;
DROP FUNCTION IF EXISTS prevent_sales_workflow_audit_mutation();
DROP TABLE IF EXISTS sales_workflow_activation_events;
DROP TABLE IF EXISTS sales_workflow_approval_events;
DROP TABLE IF EXISTS sales_workflow_versions;
