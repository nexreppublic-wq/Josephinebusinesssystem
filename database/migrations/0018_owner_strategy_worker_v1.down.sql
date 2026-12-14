DROP INDEX owner_strategy_contributions_reused_from_idx;
DROP INDEX owner_strategy_runs_retry_of_idx;

ALTER TABLE owner_strategy_contributions
  DROP CONSTRAINT owner_strategy_contributions_reuse_check,
  DROP COLUMN reused_from_contribution_id;

ALTER TABLE owner_strategy_runs
  DROP CONSTRAINT owner_strategy_runs_retry_authorization_check,
  DROP COLUMN possible_prior_cost_acknowledged,
  DROP COLUMN retry_authorized_at,
  DROP COLUMN retry_authorized_by,
  DROP COLUMN retry_of_run_id;
