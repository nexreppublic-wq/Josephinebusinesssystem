-- OPTIONAL OFFLINE CANDIDATE: not discovered by the production migration runner.
-- Prerequisite: existing channel core and human-send schema. No business rows updated.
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
