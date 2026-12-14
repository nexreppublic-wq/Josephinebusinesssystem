-- OAuth attempts are workspace-owned. State/code/token values are never business data.
CREATE TABLE meta_authorization_attempts (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES meta_workspaces(id),owner_session_hash text NOT NULL,
 state_hash text NOT NULL UNIQUE,expires_at timestamptz NOT NULL,consumed_at timestamptz,
 status text NOT NULL CHECK(status IN ('CONNECTING','SELECT_ACCOUNT','COMPLETED','DENIED','EXPIRED','INVALID','PERMISSION_LIMITED','ERROR','DISCONNECTED')),
 credential_reference uuid,discovery jsonb NOT NULL DEFAULT '[]',error_code text,
 evidence_kind text NOT NULL CHECK(evidence_kind IN ('REAL','MOCK')),created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(workspace_id,id)
);
CREATE INDEX meta_auth_owner ON meta_authorization_attempts(workspace_id,owner_session_hash,created_at DESC);
-- Dedicated encrypted secret boundary. Never returned by business repositories/client API.
CREATE TABLE meta_oauth_secret_vault (
 reference_id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES meta_workspaces(id),attempt_id uuid NOT NULL,
 ciphertext text NOT NULL,nonce text NOT NULL,auth_tag text NOT NULL,expires_at timestamptz,revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(workspace_id,reference_id),FOREIGN KEY(workspace_id,attempt_id) REFERENCES meta_authorization_attempts(workspace_id,id)
);
ALTER TABLE meta_authorization_attempts ADD CONSTRAINT meta_auth_vault_scope FOREIGN KEY(workspace_id,credential_reference) REFERENCES meta_oauth_secret_vault(workspace_id,reference_id);
CREATE TABLE meta_connection_authorization (
 connection_id uuid PRIMARY KEY,workspace_id uuid NOT NULL,credential_reference uuid NOT NULL,
 account_name text NOT NULL,business_name text,expires_at timestamptz,
 lifecycle text NOT NULL CHECK(lifecycle IN ('CONNECTED','EXPIRING','EXPIRED','REVOKED','NEEDS_RECONNECT','PERMISSION_CHANGED','DISCONNECTED')),
 evidence_kind text NOT NULL CHECK(evidence_kind IN ('REAL','MOCK')),
 FOREIGN KEY(workspace_id,connection_id) REFERENCES workspace_meta_connections(workspace_id,connection_id),
 FOREIGN KEY(workspace_id,credential_reference) REFERENCES meta_oauth_secret_vault(workspace_id,reference_id)
);
