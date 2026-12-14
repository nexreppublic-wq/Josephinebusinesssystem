-- Additive V8 contract. No historical evidence or business rows rewritten.
ALTER TABLE whatsapp_channel_connections ADD COLUMN transport_mode text NOT NULL DEFAULT 'COEXISTENCE' CHECK(transport_mode IN ('COEXISTENCE','PURE_CLOUD'));
ALTER TABLE whatsapp_channel_connections ADD COLUMN cloud_api_confirmed_at timestamptz;
ALTER TABLE whatsapp_channel_connections ADD COLUMN cloud_api_confirmation_reference text CHECK(cloud_api_confirmation_reference IS NULL OR btrim(cloud_api_confirmation_reference)<>'');
DO $$ DECLARE names text[]; BEGIN
 SELECT array_agg(conname) INTO names FROM pg_constraint WHERE conrelid='whatsapp_channel_connections'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%coexistence_evidence_at IS NOT NULL%';
 IF cardinality(names) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'V8_HISTORICAL_CONNECTION_CONTRACT_MISMATCH'; END IF;
 EXECUTE format('ALTER TABLE whatsapp_channel_connections DROP CONSTRAINT %I',names[1]);
END $$;
ALTER TABLE whatsapp_channel_connections ADD CONSTRAINT whatsapp_connection_mode_authority CHECK(state<>'CONNECTED' OR (transport_mode='COEXISTENCE' AND coexistence_evidence_at IS NOT NULL) OR (transport_mode='PURE_CLOUD' AND cloud_api_confirmed_at IS NOT NULL AND cloud_api_confirmation_reference IS NOT NULL));
CREATE TABLE student_whatsapp_installation (
 singleton boolean PRIMARY KEY CHECK(singleton),connection_id uuid NOT NULL UNIQUE REFERENCES whatsapp_channel_connections(id) ON DELETE RESTRICT,
 company_id text NOT NULL CHECK(btrim(company_id)<>''),workspace_id uuid NOT NULL,brain_version_id uuid NOT NULL,
 config_digest text NOT NULL CHECK(config_digest~'^[a-f0-9]{64}$'),revision integer NOT NULL CHECK(revision>0),
 enabled boolean NOT NULL DEFAULT false,allow_outbound boolean NOT NULL DEFAULT false,allow_ai boolean NOT NULL DEFAULT false,updated_at timestamptz NOT NULL
);
CREATE TABLE whatsapp_reply_policies (
 connection_id uuid PRIMARY KEY REFERENCES whatsapp_channel_connections(id) ON DELETE RESTRICT,
 mode text NOT NULL DEFAULT 'OFF' CHECK(mode IN ('OFF','AI_AUTO','WORKFLOW_AUTO','HUMAN_APPROVAL','HUMAN_ONLY')),
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 rules jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(rules)='array'),
 updated_at timestamptz NOT NULL
);
CREATE TABLE whatsapp_reply_decisions (
 id uuid PRIMARY KEY,
 source_event_id uuid NOT NULL UNIQUE REFERENCES whatsapp_webhook_events(id) ON DELETE RESTRICT,
 connection_id uuid NOT NULL REFERENCES whatsapp_reply_policies(connection_id) ON DELETE RESTRICT,
 conversation_id uuid NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE RESTRICT,
 policy_revision integer NOT NULL CHECK(policy_revision>=0),
 ownership_revision integer NOT NULL CHECK(ownership_revision>=0),
 mode text NOT NULL CHECK(mode IN ('AI_AUTO','WORKFLOW_AUTO','HUMAN_APPROVAL')),
 brain_stamp text NOT NULL,
 status text NOT NULL CHECK(status IN ('PREPARING','NO_REPLY','HANDOFF','FAILED','DRAFT','APPROVED','REJECTED','QUEUED','STALE')),
 text_content text,
 requires_approval boolean NOT NULL DEFAULT false,
 rule_id text,
 reviewed_by text,
 created_at timestamptz NOT NULL,
 updated_at timestamptz NOT NULL
);
CREATE TABLE whatsapp_reply_policy_audit (
 id uuid PRIMARY KEY,
 connection_id uuid NOT NULL REFERENCES whatsapp_reply_policies(connection_id) ON DELETE RESTRICT,
 decision_id uuid REFERENCES whatsapp_reply_decisions(id) ON DELETE RESTRICT,
 action text NOT NULL CHECK(action IN ('POLICY_CHANGED','APPROVED','REJECTED')),
 revision integer NOT NULL,
 actor_reference text NOT NULL CHECK(btrim(actor_reference)<>''),
 details jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(details)='object'),
 occurred_at timestamptz NOT NULL
);
ALTER TABLE whatsapp_outbound_intents ADD COLUMN reply_decision_id uuid UNIQUE REFERENCES whatsapp_reply_decisions(id) ON DELETE RESTRICT;
CREATE INDEX whatsapp_reply_drafts_idx ON whatsapp_reply_decisions(connection_id,status,created_at);
CREATE INDEX whatsapp_reply_conversation_idx ON whatsapp_reply_decisions(conversation_id,created_at);
CREATE INDEX whatsapp_reply_audit_scope_idx ON whatsapp_reply_policy_audit(connection_id,occurred_at);
