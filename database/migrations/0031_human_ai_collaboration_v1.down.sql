DROP TRIGGER IF EXISTS agent_working_preference_versions_immutable ON agent_working_preference_versions;
DROP FUNCTION IF EXISTS prevent_working_preference_version_mutation();
DROP TABLE IF EXISTS agent_working_preference_versions;
DROP TABLE IF EXISTS agent_working_preferences;
DROP TABLE IF EXISTS agent_working_preference_proposals;
