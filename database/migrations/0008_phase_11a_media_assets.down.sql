DROP TABLE asset_media_details;
DROP INDEX asset_pending_approval_unique;
-- Preserve approval history: rollback is only allowed when no ASSET approvals exist.
ALTER TABLE approvals DROP CONSTRAINT approvals_subject_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_subject_type_check CHECK(subject_type IN ('CAMPAIGN','CAMPAIGN_STAGE','TASK','AGENT_OUTPUT','HANDOFF'));
