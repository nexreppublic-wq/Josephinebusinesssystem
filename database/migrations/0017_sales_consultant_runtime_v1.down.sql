UPDATE agent_registry
SET status = 'NOT_INSTALLED', installed_at = NULL
WHERE agent_id = 'sales-consultant';

DROP TABLE IF EXISTS sales_runtime_snapshots;

ALTER TABLE agent_registry
  ADD CONSTRAINT agent_registry_sales_installation_check
  CHECK (agent_id <> 'sales-consultant' OR status = 'NOT_INSTALLED');
