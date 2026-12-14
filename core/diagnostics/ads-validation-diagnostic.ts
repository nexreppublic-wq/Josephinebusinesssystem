const AdsAuthorityValidator = "ADS_EFFECTIVE_INPUT_CONTRACT" as const;
const AdsDomainValidator = "ADS_SETUP_PACKAGE_DOMAIN_SCHEMA" as const;

const authorityReasonCodes = new Set([
  "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT",
  "HUMAN_INPUT_CONFLICT",
  "HUMAN_INPUT_OUT_OF_SCOPE",
  "HUMAN_INPUT_UNRESOLVED",
  "RESOLVED_FIELD_REPORTED_MISSING",
  "UNAUTHORIZED_UNRESOLVED_FIELD",
  "INVALID_CONFLICT_EVIDENCE",
  "NEW_SEMANTIC_CONFLICT_REQUIRES_HUMAN",
]);
const domainReasonCodes = new Set([
  "READY_CHECKLIST_METADATA_INVALID",
  "ADS_CHECKLIST_VARIANT_INVALID",
  "ADS_OUTPUT_SCHEMA_INVALID",
]);
const safeFieldKeys = new Set([
  "cta_destination",
  "campaign_schedule",
  "creative_paid_ads_authorization",
  "tracking_configuration",
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface SafeAdsValidationFailure {
  stage: "ADS_OUTPUT_VALIDATION";
  code: string;
  validator: typeof AdsAuthorityValidator | typeof AdsDomainValidator;
  fields: string[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function fixedFields(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((field): field is string =>
    typeof field === "string" && safeFieldKeys.has(field)))];
}

export function safePersistedAdsValidationFailure(details: unknown): SafeAdsValidationFailure | null {
  const source = record(details);
  if (!source) return null;

  const authority = record(source.adsValidation);
  if (authority?.validator === AdsAuthorityValidator
    && typeof authority.reasonCode === "string"
    && authorityReasonCodes.has(authority.reasonCode)) {
    return {
      stage: "ADS_OUTPUT_VALIDATION",
      code: authority.reasonCode,
      validator: AdsAuthorityValidator,
      fields: fixedFields(authority.normalizedFields),
    };
  }

  const domain = record(source.adsDomainValidation);
  if (domain?.validator === AdsDomainValidator
    && typeof domain.reasonCode === "string"
    && domainReasonCodes.has(domain.reasonCode)) {
    const fields = Array.isArray(domain.checklistFindings)
      ? fixedFields(domain.checklistFindings.map((finding) => record(finding)?.normalizedFieldKey))
      : [];
    return {
      stage: "ADS_OUTPUT_VALIDATION",
      code: domain.reasonCode,
      validator: AdsDomainValidator,
      fields,
    };
  }
  return null;
}

export function formatAdsValidationLog(
  failure: SafeAdsValidationFailure,
  context: { taskId: string; runId: string },
): string {
  if (!uuidPattern.test(context.taskId) || !uuidPattern.test(context.runId)) {
    throw new Error("ADS_VALIDATION_LOG_CONTEXT_INVALID");
  }
  return `STUDENT_ADS_VALIDATION_FAILED ${JSON.stringify({
    stage: failure.stage,
    code: failure.code,
    validator: failure.validator,
    fields: failure.fields,
    taskId: context.taskId,
    runId: context.runId,
  })}`;
}
