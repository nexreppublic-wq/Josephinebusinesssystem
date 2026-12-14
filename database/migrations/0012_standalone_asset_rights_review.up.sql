-- Only asset rights review can be independent of a Campaign.
ALTER TABLE approvals ALTER COLUMN campaign_id DROP NOT NULL;
ALTER TABLE approvals ADD CONSTRAINT approvals_campaign_required_except_asset
 CHECK (campaign_id IS NOT NULL OR subject_type='ASSET');
