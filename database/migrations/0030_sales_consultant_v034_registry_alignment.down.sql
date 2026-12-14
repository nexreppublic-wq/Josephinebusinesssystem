UPDATE agent_registry
SET package_version = '0.3.1',
    updated_at = CURRENT_TIMESTAMP
WHERE agent_id = 'sales-consultant'
  AND package_version = '0.3.4'
  AND status = 'LIVE';
