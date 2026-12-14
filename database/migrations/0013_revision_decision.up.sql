ALTER TABLE approvals DROP CONSTRAINT approvals_status_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_status_check CHECK(status IN('PENDING','APPROVED','REJECTED','REQUEST_REVISION','CANCELLED'));
ALTER TABLE approvals ADD CONSTRAINT approvals_revision_decision_check CHECK(status<>'REQUEST_REVISION' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL AND decision_note IS NOT NULL AND length(trim(decision_note))>0));
