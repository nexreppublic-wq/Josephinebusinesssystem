-- Durable Owner Strategy worker state. This migration is additive and does not
-- alter Campaign, Task, Approval, Handoff, Meta, or canonical Agent Package data.
ALTER TABLE owner_strategy_runs
  ADD COLUMN retry_of_run_id uuid REFERENCES owner_strategy_runs(run_id) ON DELETE RESTRICT,
  ADD COLUMN retry_authorized_by text,
  ADD COLUMN retry_authorized_at timestamptz,
  ADD COLUMN possible_prior_cost_acknowledged boolean NOT NULL DEFAULT false;

ALTER TABLE owner_strategy_runs
  ADD CONSTRAINT owner_strategy_runs_retry_authorization_check CHECK (
    (trigger = 'INITIAL' AND retry_of_run_id IS NULL AND retry_authorized_by IS NULL
      AND retry_authorized_at IS NULL AND possible_prior_cost_acknowledged = false)
    OR
    (trigger = 'HUMAN_RETRY' AND retry_of_run_id IS NOT NULL
      AND btrim(retry_authorized_by) <> '' AND retry_authorized_at IS NOT NULL
      AND possible_prior_cost_acknowledged = true)
  );

ALTER TABLE owner_strategy_contributions
  ADD COLUMN reused_from_contribution_id uuid
    REFERENCES owner_strategy_contributions(contribution_id) ON DELETE RESTRICT;

ALTER TABLE owner_strategy_contributions
  ADD CONSTRAINT owner_strategy_contributions_reuse_check CHECK (
    reused_from_contribution_id IS NULL OR status = 'SUCCEEDED'
  );

CREATE INDEX owner_strategy_runs_retry_of_idx
  ON owner_strategy_runs(retry_of_run_id) WHERE retry_of_run_id IS NOT NULL;
CREATE INDEX owner_strategy_contributions_reused_from_idx
  ON owner_strategy_contributions(reused_from_contribution_id)
  WHERE reused_from_contribution_id IS NOT NULL;
