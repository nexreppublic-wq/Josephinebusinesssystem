ALTER TABLE asset_media_details DROP CONSTRAINT asset_media_details_source_check;
ALTER TABLE asset_media_details ADD CONSTRAINT asset_media_details_source_check CHECK(source IN ('USER_UPLOADED','EXTERNAL_GENERATED','INTERNAL_RENDERED'));
ALTER TABLE asset_media_details ADD COLUMN media_role text NOT NULL DEFAULT 'UNCLASSIFIED' CHECK(media_role IN ('UNCLASSIFIED','RAW_VIDEO','EDITED_VIDEO','FINAL_MP4'));

CREATE TABLE editing_jobs (
 id uuid PRIMARY KEY,
 schema_version text NOT NULL,
 campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
 creative_output_id uuid NOT NULL REFERENCES agent_outputs(id) ON DELETE RESTRICT,
 editing_package jsonb NOT NULL,
 result jsonb,
 status text NOT NULL CHECK(status IN ('PENDING','RUNNING','TECHNICAL_PASS','FAILED')),
 failure_message text,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE final_media_details (
 asset_reference_id uuid PRIMARY KEY REFERENCES asset_references(id) ON DELETE RESTRICT,
 editing_job_id uuid NOT NULL UNIQUE REFERENCES editing_jobs(id) ON DELETE RESTRICT,
 technical_qa jsonb NOT NULL,
 human_review_approval_id uuid NOT NULL REFERENCES approvals(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
