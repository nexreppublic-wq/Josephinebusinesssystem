UPDATE agent_registry
SET status = 'DISABLED',
    updated_at = CURRENT_TIMESTAMP
WHERE agent_id IN ('marketing-manager', 'brand-ambassador')
  AND package_version = '1.0.0';
