UPDATE agent_registry
SET status = 'LIVE',
    installed_at = COALESCE(installed_at, CURRENT_TIMESTAMP),
    updated_at = CURRENT_TIMESTAMP
WHERE agent_id IN ('marketing-manager', 'brand-ambassador')
  AND package_version = '1.0.0';
