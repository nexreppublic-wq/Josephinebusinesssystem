CREATE UNIQUE INDEX tasks_one_per_campaign_stage_idx
  ON tasks(campaign_stage_id)
  WHERE campaign_stage_id IS NOT NULL;

CREATE UNIQUE INDEX agent_outputs_one_per_run_idx
  ON agent_outputs(agent_run_id);

CREATE UNIQUE INDEX approvals_one_active_per_subject_idx
  ON approvals(subject_type, subject_id)
  WHERE status IN ('PENDING', 'APPROVED');

CREATE UNIQUE INDEX handoffs_unique_transfer_idx
  ON handoffs(
    campaign_id,
    source_agent_output_id,
    from_agent_id,
    to_agent_id,
    contract_name,
    contract_version
  )
  WHERE source_agent_output_id IS NOT NULL;

