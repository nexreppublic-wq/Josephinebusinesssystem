-- Remove only Owner Strategy Session V1 advisory-owned objects.
ALTER TABLE owner_strategy_sessions
  DROP CONSTRAINT owner_strategy_sessions_conversion_fk;
ALTER TABLE owner_strategy_sessions
  DROP CONSTRAINT owner_strategy_sessions_final_contribution_fk;

DROP TABLE owner_strategy_conversions;
DROP TABLE owner_strategy_context_sources;
DROP TABLE owner_strategy_contributions;
DROP TABLE owner_strategy_runs;
DROP TABLE owner_strategy_sessions;
