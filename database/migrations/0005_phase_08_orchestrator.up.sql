ALTER TABLE conversations
  ADD COLUMN conversation_type text NOT NULL DEFAULT 'AI_TEAM'
    CHECK (conversation_type IN ('AI_TEAM', 'EMPLOYEE_WORKSPACE')),
  ADD COLUMN workspace_agent_id text REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  ADD CONSTRAINT conversations_workspace_agent_required CHECK (
    (conversation_type = 'AI_TEAM' AND workspace_agent_id IS NULL)
    OR (conversation_type = 'EMPLOYEE_WORKSPACE' AND workspace_agent_id IS NOT NULL)
  );

CREATE TABLE routing_decisions (
  id uuid PRIMARY KEY,
  schema_version text NOT NULL CHECK (schema_version = '1.0.0'),
  request_id uuid NOT NULL UNIQUE,
  idempotency_key text NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  request_message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  response_message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  conversation_type text NOT NULL CHECK (conversation_type IN ('AI_TEAM', 'EMPLOYEE_WORKSPACE')),
  workspace_agent_id text REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  user_intent text NOT NULL CHECK (user_intent IN (
    'MARKETING_CAMPAIGN', 'CREATIVE_PRODUCTION', 'ADS_SETUP', 'SALES', 'SYSTEM_STATUS', 'AMBIGUOUS'
  )),
  campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  resolved_agent text REFERENCES agent_registry(agent_id) ON DELETE RESTRICT,
  routing_reason text NOT NULL CHECK (btrim(routing_reason) <> ''),
  required_inputs jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(required_inputs) = 'array'),
  missing_inputs jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(missing_inputs) = 'array'),
  workflow_state text NOT NULL CHECK (btrim(workflow_state) <> ''),
  approval_state text NOT NULL CHECK (btrim(approval_state) <> ''),
  next_action text NOT NULL CHECK (next_action IN (
    'RUN_AGENT', 'REVIEW_APPROVAL', 'ANSWER_STATUS', 'ASK_CLARIFYING_QUESTION', 'RETRY_TASK', 'BLOCKED'
  )),
  blocked_reason text,
  created_task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  model_usage jsonb CHECK (model_usage IS NULL OR jsonb_typeof(model_usage) = 'object'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  decided_at timestamptz NOT NULL,
  CHECK (next_action <> 'BLOCKED' OR blocked_reason IS NOT NULL),
  CHECK (
    (conversation_type = 'AI_TEAM' AND workspace_agent_id IS NULL)
    OR (conversation_type = 'EMPLOYEE_WORKSPACE' AND workspace_agent_id IS NOT NULL)
  )
);

CREATE INDEX routing_decisions_conversation_idx
  ON routing_decisions(conversation_id, decided_at);
CREATE INDEX routing_decisions_campaign_idx
  ON routing_decisions(campaign_id, decided_at)
  WHERE campaign_id IS NOT NULL;

CREATE FUNCTION prevent_routing_decision_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Routing decisions are immutable';
END;
$$;

CREATE TRIGGER routing_decisions_immutable
BEFORE UPDATE ON routing_decisions
FOR EACH ROW
EXECUTE FUNCTION prevent_routing_decision_mutation();
