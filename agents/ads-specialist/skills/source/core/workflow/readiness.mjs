import { assertCredentialFree, deepFreeze, isNonEmptyString, parseTime, unique } from "./safety.mjs";

export function evaluateAdsReadiness({
  campaignId,
  authorityResult,
  planAssessment,
  creativeIntake,
  marketingBrief,
  trackingContext,
  complianceContext,
  platformContext,
  evaluatedAt = new Date().toISOString(),
} = {}) {
  assertCredentialFree({
    campaignId,
    authorityResult,
    planAssessment,
    creativeIntake,
    marketingBrief,
    trackingContext,
    complianceContext,
    platformContext,
  });
  const checks = [];
  const check = (name, passed, blockingIssue, evidence) => {
    checks.push({ name, result: passed ? "PASS" : "BLOCKED", blockingIssue: passed ? null : blockingIssue, evidence });
  };

  check("authoritativeInputs", authorityResult?.status === "VALIDATED", "AUTHORITATIVE_INPUTS_INVALID", authorityResult?.status ?? "MISSING");
  check("planning", planAssessment?.status === "PLAN_DRAFTED", "ADVERTISING_PLAN_INCOMPLETE", planAssessment?.status ?? "MISSING");
  check("creative", creativeIntake?.status === "APPROVED_ASSET_READY", "APPROVED_CREATIVE_REQUIRED", creativeIntake?.status ?? "MISSING");
  check("destination", isNonEmptyString(marketingBrief?.destination) && marketingBrief?.ctaStatus === "APPROVED", "DESTINATION_OR_CTA_UNAPPROVED", marketingBrief?.ctaStatus ?? "MISSING");

  const budget = marketingBrief?.budgetGuardrail;
  check(
    "budget",
    budget && /^[A-Z]{3}$/.test(budget.currency ?? "") && Number.isFinite(budget.maximumTotalSpend) && budget.maximumTotalSpend >= 0,
    "BUDGET_GUARDRAIL_INVALID",
    budget ? "CURRENCY_AND_MAXIMUM_TOTAL_PRESENT" : "MISSING",
  );

  const dates = marketingBrief?.campaignDates;
  const start = parseTime(dates?.start);
  const end = parseTime(dates?.end);
  check("schedule", start !== null && end !== null && start < end && isNonEmptyString(dates?.timezone), "SCHEDULE_INVALID", dates ? "DATES_EVALUATED" : "MISSING");
  check("tracking", new Set(["VERIFIED", "NOT_REQUIRED_APPROVED"]).has(trackingContext?.status), "TRACKING_UNRESOLVED", trackingContext?.status ?? "MISSING");
  check("compliance", complianceContext?.status === "APPROVED", "COMPLIANCE_UNRESOLVED", complianceContext?.status ?? "MISSING");

  const platformKnown = platformContext?.status === "VERIFIED"
    && isNonEmptyString(platformContext?.platform)
    && isNonEmptyString(platformContext?.environment)
    && isNonEmptyString(platformContext?.targetReference);
  check("platformContext", platformKnown, "PLATFORM_CONTEXT_UNVERIFIED", platformContext?.status ?? "MISSING");

  const blockingIssues = checks.filter((item) => item.result === "BLOCKED").map((item) => item.blockingIssue);
  const status = authorityResult?.status === "CONFLICTED"
    ? "CONFLICTED"
    : blockingIssues.length > 0
      ? "BLOCKED"
      : "READY";

  return deepFreeze({
    resultType: "ADS_READINESS_RESULT",
    campaignId: campaignId ?? null,
    evaluatedAt,
    status,
    checks,
    blockingIssues: unique(blockingIssues),
    warnings: [],
    planningRemediationAllowed: true,
    finalBuildAllowed: status === "READY",
    executionAuthorized: false,
    humanActionRequired: status === "READY" ? "REVIEW_BUILD_CONFIGURATION" : "RESOLVE_BLOCKING_INPUTS",
  });
}
