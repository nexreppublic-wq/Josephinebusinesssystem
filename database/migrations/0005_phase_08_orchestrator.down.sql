DROP TRIGGER IF EXISTS routing_decisions_immutable ON routing_decisions;
DROP FUNCTION IF EXISTS prevent_routing_decision_mutation();
DROP TABLE IF EXISTS routing_decisions;
ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_workspace_agent_required;
ALTER TABLE conversations DROP COLUMN IF EXISTS workspace_agent_id;
ALTER TABLE conversations DROP COLUMN IF EXISTS conversation_type;
