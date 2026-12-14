-- Fail safely rather than deleting standalone approval evidence during rollback.
ALTER TABLE approvals ALTER COLUMN campaign_id SET NOT NULL;
ALTER TABLE approvals DROP CONSTRAINT approvals_campaign_required_except_asset;
