INSERT INTO agent_registry (
  agent_id,
  schema_version,
  display_name,
  package_version,
  manifest_schema_version,
  package_path,
  status,
  capabilities,
  installed_at
) VALUES
  (
    'marketing-manager', '1.0.0', 'AI Marketing Manager', '1.0.0',
    '1.0.0', 'agents/marketing-manager', 'LIVE', '[]'::jsonb, CURRENT_TIMESTAMP
  ),
  (
    'brand-ambassador', '1.0.0', 'AI Brand Ambassador', '1.0.0',
    '1.0.0', 'agents/brand-ambassador', 'LIVE',
    '["creative-package","rights-consent-gates","revision-loop"]'::jsonb, CURRENT_TIMESTAMP
  ),
  (
    'ads-specialist', '1.0.0', 'AI Ads Specialist', '1.0.0',
    '1.0.0', 'agents/ads-specialist', 'LIVE',
    '["campaign-intake","ads-analysis","ads-recommendations","ads-launch-preparation","performance-monitoring","optimization"]'::jsonb,
    '2026-09-16T00:00:00+08:00'::timestamptz
  ),
  (
    'sales-consultant', '1.0.0', 'AI Sales Consultant', '0.3.4',
    '1.0.0', 'agents/sales-consultant', 'LIVE',
    '["sales-qualification","intent-classification","follow-up","human-handoff","company-brain-grounding","local-preview"]'::jsonb,
    '2026-09-30T00:00:00+08:00'::timestamptz
  )
ON CONFLICT (agent_id) DO UPDATE SET
  schema_version = EXCLUDED.schema_version,
  display_name = EXCLUDED.display_name,
  package_version = EXCLUDED.package_version,
  manifest_schema_version = EXCLUDED.manifest_schema_version,
  package_path = EXCLUDED.package_path,
  status = EXCLUDED.status,
  capabilities = EXCLUDED.capabilities,
  installed_at = EXCLUDED.installed_at,
  updated_at = CURRENT_TIMESTAMP;
