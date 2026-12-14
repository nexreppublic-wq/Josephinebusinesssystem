-- Additive routing values for read-only Owner Strategy context preparation.
ALTER TABLE routing_decisions DROP CONSTRAINT routing_decisions_user_intent_check;
ALTER TABLE routing_decisions ADD CONSTRAINT routing_decisions_user_intent_check CHECK (user_intent IN (
  'MARKETING_CAMPAIGN', 'CREATIVE_PRODUCTION', 'ADS_SETUP', 'SALES',
  'SYSTEM_STATUS', 'AMBIGUOUS', 'OWNER_ADVISORY_QUERY'
));

ALTER TABLE routing_decisions DROP CONSTRAINT routing_decisions_next_action_check;
ALTER TABLE routing_decisions ADD CONSTRAINT routing_decisions_next_action_check CHECK (next_action IN (
  'RUN_AGENT', 'REVIEW_APPROVAL', 'ANSWER_STATUS', 'ASK_CLARIFYING_QUESTION',
  'RETRY_TASK', 'BLOCKED', 'ADVISORY_CONTEXT_READY'
));
