ALTER TABLE approvals DROP CONSTRAINT approvals_subject_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_subject_type_check CHECK (subject_type IN ('CAMPAIGN','CAMPAIGN_STAGE','TASK','AGENT_OUTPUT','HANDOFF','ASSET'));
CREATE UNIQUE INDEX asset_pending_approval_unique ON approvals(subject_id) WHERE subject_type='ASSET' AND status='PENDING';
CREATE TABLE asset_media_details (
 asset_reference_id uuid PRIMARY KEY REFERENCES asset_references(id) ON DELETE RESTRICT,
 asset_id uuid NOT NULL REFERENCES asset_references(id) ON DELETE RESTRICT,
 version integer NOT NULL CHECK(version>0),
 is_current boolean NOT NULL DEFAULT true,
 previous_version_id uuid REFERENCES asset_references(id) ON DELETE RESTRICT,
 filename text NOT NULL,
 source text NOT NULL CHECK(source IN ('USER_UPLOADED','EXTERNAL_GENERATED')),
 source_provider text NOT NULL DEFAULT '',
 task_id uuid REFERENCES tasks(id) ON DELETE RESTRICT,
 creative_output_id uuid REFERENCES agent_outputs(id) ON DELETE RESTRICT,
 employee_id text REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
 uploaded_by jsonb NOT NULL,
 rights_confirmed boolean NOT NULL,
 consent_required boolean NOT NULL,
 consent_confirmed boolean NOT NULL,
 paid_ads_allowed boolean NOT NULL,
 rights_notes text NOT NULL DEFAULT '',
 status text NOT NULL CHECK(status IN ('UPLOADED','IN_REVIEW','APPROVED','REVISION_REQUIRED','ARCHIVED')),
 approval_id uuid REFERENCES approvals(id) ON DELETE RESTRICT,
 archived_from text,
 archived_at timestamptz,
 updated_at timestamptz NOT NULL,
 upload_request_id uuid NOT NULL UNIQUE,
 UNIQUE(asset_id,version)
);
CREATE UNIQUE INDEX asset_current_version_unique ON asset_media_details(asset_id) WHERE is_current;
CREATE INDEX asset_media_status_idx ON asset_media_details(status);
