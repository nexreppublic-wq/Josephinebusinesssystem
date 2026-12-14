CREATE TABLE meta_performance_analyses (
 analysis_id uuid PRIMARY KEY,
 snapshot_id uuid NOT NULL REFERENCES meta_performance_snapshots(snapshot_id) ON DELETE RESTRICT,
 workspace_id uuid NOT NULL,
 connection_id uuid NOT NULL,
 created_at timestamptz NOT NULL,
 provider text NOT NULL,
 model text NOT NULL,
 usage_call_key text,
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 CHECK(payload->>'analysisId'=analysis_id::text AND payload->>'snapshotId'=snapshot_id::text AND payload->>'workspaceId'=workspace_id::text AND payload->>'connectionId'=connection_id::text),
 FOREIGN KEY(workspace_id,connection_id) REFERENCES workspace_meta_connections(workspace_id,connection_id)
);
CREATE INDEX meta_performance_analysis_scope ON meta_performance_analyses(workspace_id,connection_id,snapshot_id,created_at DESC);
