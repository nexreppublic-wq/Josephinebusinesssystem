import { createDiagnosisPackage } from "../diagnosis/diagnosis-engine.mjs";
import { assertCredentialFree, deepFreeze, unique } from "./safety.mjs";

export function createOperationalReportingLoop({
  diagnosisInput,
  executionReceipts = [],
  learningCandidates = [],
} = {}) {
  assertCredentialFree({ diagnosisInput, executionReceipts, learningCandidates });
  const diagnosisPackage = createDiagnosisPackage(diagnosisInput);
  const verifiedReceipts = executionReceipts.filter((receipt) =>
    receipt?.receiptType === "EXECUTION_RECEIPT"
    && receipt?.credentialIncluded === false
    && receipt?.readBackVerification === "VERIFIED",
  );
  const report = diagnosisPackage.internalReport;
  const recommendationTypes = report.recommendedActions.map((item) => item.type);
  const handoffs = [];
  if (recommendationTypes.includes("CREATIVE_REFRESH_REQUEST")) handoffs.push("BRAND_AMBASSADOR_CREATIVE_REFRESH");
  if (recommendationTypes.includes("STRATEGIC_ESCALATION")) handoffs.push("MARKETING_MANAGER_STRATEGIC_ESCALATION");
  if (recommendationTypes.includes("PREPARE_ACTION")) handoffs.push("HUMAN_GATE_H_ACTION_REVIEW");
  if (recommendationTypes.includes("ASK_HUMAN")) handoffs.push("HUMAN_EVIDENCE_REQUEST");

  const normalizedCandidates = learningCandidates.map((candidate, index) => ({
    candidateId: candidate.candidateId ?? `learning-${index + 1}`,
    campaignId: candidate.campaignId ?? diagnosisInput.scope.campaignId,
    statement: candidate.statement,
    evidence: candidate.evidence ?? [],
    scope: candidate.scope ?? `CAMPAIGN:${diagnosisInput.scope.campaignId}`,
    confidence: candidate.confidence ?? "LOW",
    limitations: candidate.limitations ?? [],
    proposedDestination: candidate.proposedDestination ?? "COMPANY_BRAIN",
    gateIStatus: "PENDING_REVIEW",
    writeBackStatus: "NOT_AUTHORIZED",
  }));

  return deepFreeze({
    resultType: "OPERATIONAL_REPORTING_AND_OPTIMIZATION_LOOP",
    internalDiagnosticReport: report,
    studentFacingSummary: diagnosisPackage.studentSummary,
    executedActions: verifiedReceipts.map((receipt) => ({
      executionId: receipt.executionId,
      action: receipt.action,
      result: receipt.result,
      finalState: receipt.finalState,
    })),
    unsupportedExecutionClaimsRejected: executionReceipts.length - verifiedReceipts.length,
    recommendedActions: report.recommendedActions,
    handoffs: unique(handoffs),
    learningCandidates: normalizedCandidates,
    companyBrainWriteBackAuthorized: false,
    optimizationExecutionAuthorized: false,
  });
}
