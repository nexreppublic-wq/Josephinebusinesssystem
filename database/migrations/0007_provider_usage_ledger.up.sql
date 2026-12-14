CREATE TABLE provider_usage_records (
  call_key text PRIMARY KEY,
  occurred_at timestamptz,
  record jsonb NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX provider_usage_records_month_idx ON provider_usage_records(occurred_at);
CREATE TABLE provider_usage_reconciliation_issues (
  issue_key text PRIMARY KEY,
  detail text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
