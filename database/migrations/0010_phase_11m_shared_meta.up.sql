-- Additive foundation only: no credential values, no historical/fixture import.
CREATE TABLE meta_workspaces (
 id uuid PRIMARY KEY, deployment_default boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX meta_single_deployment_workspace ON meta_workspaces(deployment_default) WHERE deployment_default;
INSERT INTO meta_workspaces(id,deployment_default) VALUES(gen_random_uuid(),true);
CREATE TABLE workspace_meta_connections (
 connection_id uuid PRIMARY KEY, workspace_id uuid NOT NULL UNIQUE REFERENCES meta_workspaces(id),
 ad_account_id text NOT NULL CHECK(ad_account_id ~ '^[0-9]{1,40}$'),
 business_id text CHECK(business_id ~ '^[0-9]{1,40}$'), graph_version text NOT NULL CHECK(graph_version ~ '^v[0-9]+\.[0-9]+$'),
 status text NOT NULL DEFAULT 'NOT_CONNECTED' CHECK(status IN ('NOT_CONNECTED','CONNECTED','NEEDS_RECONNECT','PERMISSION_LIMITED','ERROR')),
 scopes text[] NOT NULL DEFAULT '{}' CHECK(scopes <@ ARRAY['ads_read','ads_management','business_management']), read_capability boolean NOT NULL DEFAULT false,
 write_capability boolean NOT NULL DEFAULT false CHECK(write_capability=false),
 connected_at timestamptz, last_verified_at timestamptz, last_sync_at timestamptz,
 connection_error text CHECK(connection_error IN ('NOT_CONNECTED','EXPIRED','PERMISSION_LIMITED','ACCOUNT_INACCESSIBLE','READ_FAILED','NO_DATA','CERTIFICATION_REQUIRED','INVALID_INPUT')),
 UNIQUE(workspace_id,connection_id), CHECK(status <> 'CONNECTED' OR (read_capability AND last_verified_at IS NOT NULL AND (scopes && ARRAY['ads_read','ads_management'])))
);
CREATE TABLE meta_credential_references (
 reference_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, connection_id uuid NOT NULL,
 backend text NOT NULL CHECK(backend IN ('SECURE_ENV','SECRET_SERVICE')),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(workspace_id,connection_id),
 FOREIGN KEY(workspace_id,connection_id) REFERENCES workspace_meta_connections(workspace_id,connection_id)
);
CREATE TABLE meta_performance_snapshots (
 snapshot_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, connection_id uuid NOT NULL,
 ad_account_id text NOT NULL, date_since date NOT NULL, date_until date NOT NULL,
 captured_at timestamptz NOT NULL, evidence_kind text NOT NULL CHECK(evidence_kind IN ('REAL','MOCK','HISTORICAL')),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 CHECK(date_since<=date_until),
 CHECK(payload->>'workspaceId'=workspace_id::text AND payload->>'connectionId'=connection_id::text AND payload->>'snapshotId'=snapshot_id::text AND payload->>'adAccountId'=ad_account_id AND payload->>'evidenceKind'=evidence_kind),
 FOREIGN KEY(workspace_id,connection_id) REFERENCES workspace_meta_connections(workspace_id,connection_id)
);
CREATE INDEX meta_snapshot_scope ON meta_performance_snapshots(workspace_id,connection_id,evidence_kind,captured_at DESC);
CREATE TABLE meta_sync_records (
 sync_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, connection_id uuid NOT NULL,
 trigger_type text NOT NULL CHECK(trigger_type IN ('MANUAL','SCHEDULED','AGENT_REQUESTED')),
 status text NOT NULL CHECK(status IN ('SUCCEEDED','BLOCKED','FAILED')),
 evidence_kind text NOT NULL CHECK(evidence_kind IN ('REAL','MOCK')),
 error_code text CHECK(error_code IN ('NOT_CONNECTED','EXPIRED','PERMISSION_LIMITED','ACCOUNT_INACCESSIBLE','READ_FAILED','NO_DATA','CERTIFICATION_REQUIRED','INVALID_INPUT')), recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(workspace_id,connection_id) REFERENCES workspace_meta_connections(workspace_id,connection_id)
);
