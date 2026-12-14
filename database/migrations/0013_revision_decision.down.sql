-- Rollback refuses while revision decisions exist; never collapse or delete them.
ALTER TABLE approvals DROP CONSTRAINT approvals_revision_decision_check;
ALTER TABLE approvals DROP CONSTRAINT approvals_status_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_status_check CHECK(status IN('PENDING','APPROVED','REJECTED','CANCELLED'));
