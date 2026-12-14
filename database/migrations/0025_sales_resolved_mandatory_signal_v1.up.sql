CREATE TABLE sales_mandatory_signal_instances (
  signal_id uuid PRIMARY KEY,
  company_id text NOT NULL CHECK (btrim(company_id) <> ''),
  conversation_id text NOT NULL CHECK (btrim(conversation_id) <> ''),
  external_contact_id text NOT NULL CHECK (btrim(external_contact_id) <> ''),
  handoff_id uuid NOT NULL,
  signal_type text NOT NULL CHECK (btrim(signal_type) <> ''),
  triggering_message_id text NOT NULL CHECK (btrim(triggering_message_id) <> ''),
  triggering_message text NOT NULL CHECK (btrim(triggering_message) <> ''),
  state text NOT NULL CHECK (state IN ('OPEN','RESOLVED_BY_HUMAN')),
  human_takeover_actor text,
  human_takeover_at timestamptz,
  resolution_actor text,
  resolution_at timestamptz,
  resolution_reason text,
  return_to_ai_at timestamptz,
  return_to_ai_revision integer CHECK (return_to_ai_revision IS NULL OR return_to_ai_revision >= 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (company_id, conversation_id, handoff_id),
  UNIQUE (company_id, conversation_id, triggering_message_id, signal_type),
  FOREIGN KEY (company_id, conversation_id)
    REFERENCES sales_runtime_snapshots(company_id, conversation_id)
    DEFERRABLE INITIALLY DEFERRED,
  CHECK ((human_takeover_actor IS NULL) = (human_takeover_at IS NULL)),
  CHECK (
    (state = 'OPEN' AND resolution_actor IS NULL AND resolution_at IS NULL AND resolution_reason IS NULL)
    OR
    (state = 'RESOLVED_BY_HUMAN' AND resolution_actor IS NOT NULL AND resolution_at IS NOT NULL AND btrim(resolution_reason) <> '')
  ),
  CHECK ((return_to_ai_at IS NULL) = (return_to_ai_revision IS NULL)),
  CHECK (return_to_ai_at IS NULL OR state = 'RESOLVED_BY_HUMAN')
);

CREATE INDEX sales_mandatory_signal_active_idx
  ON sales_mandatory_signal_instances(company_id, conversation_id, state, return_to_ai_at);

CREATE INDEX sales_mandatory_signal_message_idx
  ON sales_mandatory_signal_instances(company_id, conversation_id, triggering_message_id);
