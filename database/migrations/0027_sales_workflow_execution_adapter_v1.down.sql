DROP TRIGGER IF EXISTS sales_workflow_transition_events_immutable ON sales_workflow_transition_events;
DROP FUNCTION IF EXISTS prevent_sales_workflow_transition_event_mutation();
DROP TABLE IF EXISTS sales_workflow_transition_events;
DROP TABLE IF EXISTS sales_workflow_executions;
DROP TRIGGER IF EXISTS sales_current_availability_authorities_immutable ON sales_current_availability_authorities;
DROP FUNCTION IF EXISTS prevent_sales_current_availability_authority_mutation();
DROP TABLE IF EXISTS sales_current_availability_authorities;
