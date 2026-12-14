CREATE TABLE whatsapp_channel_connections (
  id uuid PRIMARY KEY,
  company_id text NOT NULL CHECK (btrim(company_id) <> ''),
  meta_app_id text NOT NULL CHECK (meta_app_id ~ '^[0-9]+$'),
  business_account_id text NOT NULL CHECK (business_account_id ~ '^[0-9]+$'),
  waba_id text NOT NULL CHECK (waba_id ~ '^[0-9]+$'),
  phone_number_id text NOT NULL UNIQUE CHECK (phone_number_id ~ '^[0-9]+$'),
  display_phone_number text,
  credential_reference text CHECK (credential_reference IS NULL OR btrim(credential_reference) <> ''),
  webhook_public_url text NOT NULL CHECK (webhook_public_url ~ '^https://'),
  state text NOT NULL CHECK (state IN (
    'NOT_CONFIGURED','CONFIGURATION_REQUIRED','COEXISTENCE_UNVERIFIED',
    'CONNECTED','DEGRADED','ERROR'
  )),
  coexistence_evidence_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (company_id, waba_id),
  CHECK (state <> 'CONNECTED' OR coexistence_evidence_at IS NOT NULL),
  CHECK (updated_at >= created_at)
);

CREATE TABLE whatsapp_contacts (
  id uuid PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES whatsapp_channel_connections(id) ON DELETE RESTRICT,
  wa_id text NOT NULL CHECK (wa_id ~ '^[0-9]{5,32}$'),
  display_name text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (connection_id, wa_id),
  CHECK (updated_at >= created_at)
);

CREATE TABLE whatsapp_conversations (
  id uuid PRIMARY KEY,
  company_id text NOT NULL CHECK (btrim(company_id) <> ''),
  connection_id uuid NOT NULL REFERENCES whatsapp_channel_connections(id) ON DELETE RESTRICT,
  contact_id uuid NOT NULL REFERENCES whatsapp_contacts(id) ON DELETE RESTRICT,
  sales_conversation_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (connection_id, contact_id),
  CHECK (updated_at >= created_at)
);

CREATE TABLE whatsapp_conversation_ownership (
  conversation_id uuid PRIMARY KEY REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
  owner_mode text NOT NULL CHECK (owner_mode IN ('AI','WAITING_HUMAN','HUMAN')),
  revision integer NOT NULL CHECK (revision >= 0),
  handoff_reason text,
  updated_at timestamptz NOT NULL
);

CREATE TABLE whatsapp_ownership_audit_events (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
  from_owner_mode text NOT NULL CHECK (from_owner_mode IN ('AI','WAITING_HUMAN','HUMAN')),
  to_owner_mode text NOT NULL CHECK (to_owner_mode IN ('AI','WAITING_HUMAN','HUMAN')),
  from_revision integer NOT NULL CHECK (from_revision >= 0),
  to_revision integer NOT NULL CHECK (to_revision = from_revision + 1),
  actor_type text NOT NULL CHECK (actor_type IN ('SALES','HUMAN','SYSTEM')),
  actor_reference text NOT NULL CHECK (btrim(actor_reference) <> ''),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  occurred_at timestamptz NOT NULL,
  UNIQUE (conversation_id, to_revision)
);

CREATE TABLE whatsapp_webhook_events (
  id uuid PRIMARY KEY,
  connection_id uuid REFERENCES whatsapp_channel_connections(id) ON DELETE SET NULL,
  phone_number_id text NOT NULL CHECK (btrim(phone_number_id) <> ''),
  waba_id text NOT NULL CHECK (btrim(waba_id) <> ''),
  event_kind text NOT NULL CHECK (event_kind IN ('MESSAGE','STATUS')),
  external_event_id text NOT NULL CHECK (btrim(external_event_id) <> ''),
  dedupe_key text NOT NULL UNIQUE CHECK (btrim(dedupe_key) <> ''),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  normalized_event jsonb NOT NULL CHECK (jsonb_typeof(normalized_event) = 'object'),
  processing_status text NOT NULL CHECK (processing_status IN (
    'CLAIMED','PROCESSED','FAILED','DEAD_LETTER'
  )),
  failure_code text,
  claimed_at timestamptz NOT NULL,
  processed_at timestamptz,
  updated_at timestamptz NOT NULL
);

CREATE TABLE whatsapp_channel_messages (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
  source_event_id uuid UNIQUE REFERENCES whatsapp_webhook_events(id) ON DELETE RESTRICT,
  direction text NOT NULL CHECK (direction IN ('INBOUND','OUTBOUND')),
  actor text NOT NULL CHECK (actor IN ('CUSTOMER','AI','HUMAN','SYSTEM')),
  external_message_id text,
  message_type text NOT NULL CHECK (btrim(message_type) <> ''),
  text_content text,
  context_external_message_id text,
  certification_reference text,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (conversation_id, external_message_id),
  CHECK (actor <> 'HUMAN' OR certification_reference IS NOT NULL)
);

CREATE TABLE whatsapp_sales_channel_turns (
  id uuid PRIMARY KEY,
  webhook_event_id uuid NOT NULL UNIQUE REFERENCES whatsapp_webhook_events(id) ON DELETE RESTRICT,
  conversation_id uuid NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
  ownership_revision integer NOT NULL CHECK (ownership_revision >= 0),
  provider_calls integer NOT NULL CHECK (provider_calls >= 0),
  outcome text NOT NULL CHECK (outcome IN ('NO_REPLY','OUTBOUND_REPLY','HANDOFF_REQUESTED','FAILED_SAFE')),
  result_digest text NOT NULL CHECK (result_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL
);

CREATE TABLE whatsapp_outbound_intents (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
  source_event_id uuid NOT NULL REFERENCES whatsapp_webhook_events(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  recipient_wa_id text NOT NULL CHECK (recipient_wa_id ~ '^[0-9]{5,32}$'),
  text_content text NOT NULL CHECK (btrim(text_content) <> ''),
  status text NOT NULL CHECK (status IN (
    'PENDING','IN_FLIGHT','SENT','AMBIGUOUS','RETRYABLE_FAILURE',
    'PERMANENT_FAILURE','CANCELLED_OWNER'
  )),
  delivery_status text CHECK (delivery_status IS NULL OR delivery_status IN ('sent','delivered','read','failed')),
  meta_message_id text UNIQUE,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  claimed_by text,
  claimed_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (source_event_id, conversation_id),
  CHECK (updated_at >= created_at)
);

CREATE TABLE whatsapp_outbound_dispatches (
  id uuid PRIMARY KEY,
  outbound_intent_id uuid NOT NULL REFERENCES whatsapp_outbound_intents(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  status text NOT NULL CHECK (status IN (
    'STARTED','SENT','AMBIGUOUS','RETRYABLE_FAILURE','PERMANENT_FAILURE','CANCELLED_OWNER'
  )),
  meta_message_id text,
  error_code text,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (outbound_intent_id, attempt_number)
);

CREATE TABLE whatsapp_delivery_status_events (
  id uuid PRIMARY KEY,
  webhook_event_id uuid NOT NULL UNIQUE REFERENCES whatsapp_webhook_events(id) ON DELETE RESTRICT,
  outbound_intent_id uuid NOT NULL REFERENCES whatsapp_outbound_intents(id) ON DELETE CASCADE,
  meta_message_id text NOT NULL,
  delivery_status text NOT NULL CHECK (delivery_status IN ('sent','delivered','read','failed')),
  status_timestamp timestamptz NOT NULL,
  failure_code text,
  created_at timestamptz NOT NULL,
  UNIQUE (meta_message_id, delivery_status, status_timestamp)
);

CREATE INDEX whatsapp_webhook_processing_idx
  ON whatsapp_webhook_events(processing_status, claimed_at);
CREATE INDEX whatsapp_messages_conversation_idx
  ON whatsapp_channel_messages(conversation_id, occurred_at);
CREATE INDEX whatsapp_ownership_mode_idx
  ON whatsapp_conversation_ownership(owner_mode, updated_at);
CREATE INDEX whatsapp_outbox_pending_idx
  ON whatsapp_outbound_intents(status, created_at);
CREATE INDEX whatsapp_delivery_meta_idx
  ON whatsapp_delivery_status_events(meta_message_id, status_timestamp);
