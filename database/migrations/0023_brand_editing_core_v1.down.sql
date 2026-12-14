DROP TABLE final_media_details;
DROP TABLE editing_jobs;
ALTER TABLE asset_media_details DROP COLUMN media_role;
ALTER TABLE asset_media_details DROP CONSTRAINT asset_media_details_source_check;
ALTER TABLE asset_media_details ADD CONSTRAINT asset_media_details_source_check CHECK(source IN ('USER_UPLOADED','EXTERNAL_GENERATED'));
