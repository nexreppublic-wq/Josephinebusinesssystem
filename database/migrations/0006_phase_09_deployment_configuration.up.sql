-- Single deployment settings. No tenant routing or credential storage.
CREATE TABLE deployment_configuration (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton=true),
  content jsonb NOT NULL CHECK(jsonb_typeof(content)='object'),
  revision integer NOT NULL CHECK(revision>0),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE campaign_data_classifications (
  campaign_id uuid PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  classification text NOT NULL CHECK(classification IN ('SYSTEM_REQUIRED','DEVELOPMENT_TEST','PREVIEW_DEMO','PRODUCTION_BUSINESS')),
  classified_by text NOT NULL,
  classified_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_at timestamptz,
  CHECK(archived_at IS NULL OR classification='DEVELOPMENT_TEST')
);
