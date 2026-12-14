import { createHash } from "node:crypto";

import { z } from "zod";

import { safePersistedFormalWorkflowFailure } from "../collaboration/formal-workflow-failure.js";

export const ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE = "AUTHORIZE ONE NEW ADS CALL AFTER TIMEOUT";

export const AdsTimeoutRecoveryAuthorizationV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  sourceTaskId: z.uuid(),
  sourceRunId: z.uuid(),
  usageEvidenceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  previousCostStatus: z.literal("UNKNOWN"),
  authorizedBy: z.string().min(1).max(200),
  authorizedAt: z.iso.datetime({ offset: true }),
  authorizedNewCalls: z.literal(1),
  automaticReplayAllowed: z.literal(false),
}).strict();

export type AdsTimeoutRecoveryAuthorizationV1 = z.infer<typeof AdsTimeoutRecoveryAuthorizationV1Schema>;

export function adsTimeoutRecoveryEvidence(input: {
  taskId: string;
  assignedAgentId: string;
  taskStatus: string;
  stageStatus: string | null | undefined;
  upstreamApproved: boolean;
  sourceRunId: string | null | undefined;
  sourceRunStartedAt: string | null | undefined;
  sourceRunFinishedAt: string | null | undefined;
  latestRunStatus: string | null | undefined;
  latestRunError: unknown;
  latestRunHasOutput: boolean;
  latestRunHasApproval: boolean;
  latestUsageRecord: unknown;
}) {
  if (input.assignedAgentId !== "ads-specialist"
    || input.taskStatus !== "BLOCKED"
    || input.stageStatus !== "BLOCKED"
    || !input.upstreamApproved
    || input.latestRunStatus !== "FAILED"
    || input.latestRunHasOutput
    || input.latestRunHasApproval
    || !input.sourceRunId) return null;
  const failure = safePersistedFormalWorkflowFailure(
    (input.latestRunError as { details?: { formalWorkflowFailure?: unknown } } | null)?.details?.formalWorkflowFailure,
  );
  // The evidence must be carried by this exact persisted AgentRun.  A task-level
  // usage record (even one inside the Run time window) is not sufficient because
  // same-task Runs can overlap.  Older ambiguous failures therefore remain
  // fail-closed instead of being rewritten as a proven provider call.
  if (!failure
    || failure.stage !== "PROVIDER_HTTP"
    || failure.code !== "TIMEOUT"
    || failure.httpAttempted !== true) return null;
  const runEvidence = {
    taskId: input.taskId,
    sourceRunId: input.sourceRunId,
    latestRunStatus: input.latestRunStatus,
    failure,
    latestRunHasOutput: input.latestRunHasOutput,
    latestRunHasApproval: input.latestRunHasApproval,
  };
  return {
    sourceRunId: input.sourceRunId,
    usageEvidenceSha256: createHash("sha256").update(JSON.stringify(runEvidence)).digest("hex"),
    previousCostStatus: "UNKNOWN" as const,
    latestFailure: failure,
  };
}
