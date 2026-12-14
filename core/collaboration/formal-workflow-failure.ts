export const FormalWorkflowFailureStageValues = [
  "PROVIDER_CONFIGURATION",
  "PROVIDER_REQUEST",
  "PROVIDER_HTTP",
  "PROVIDER_RESPONSE_PARSE",
  "OUTPUT_SCHEMA_VALIDATION",
  "POST_RESPONSE_VALIDATION",
  "WORKFLOW_PERSISTENCE",
  "UNKNOWN",
] as const;

export const RecoveryGateFailureStage = "ROUTING_RECOVERY_GATE" as const;

export type FormalWorkflowFailureStage = typeof FormalWorkflowFailureStageValues[number];

export interface FormalWorkflowFailureDiagnostic {
  stage: FormalWorkflowFailureStage;
  code: string;
  httpAttempted: boolean | null;
  providerHttpStatus: number | null;
  providerModel: string | null;
  validationFieldPath: string | null;
}

export interface SafeProviderFailureEvidence {
  providerErrorCode?: string | null;
  httpAttempted?: boolean | null;
  providerHttpStatus?: number | null;
  providerModel?: string | null;
}

const diagnostics = new WeakMap<object, FormalWorkflowFailureDiagnostic>();

// Only schema field identities that are already part of the public employee
// output contracts may be persisted. Arbitrary Zod paths could contain array
// indexes or attacker-controlled object keys, so they fail closed to null.
const SafeValidationFieldNames = new Set([
  "schemaVersion",
  "relationship_to_current_goal",
  "campaign_name",
  "objective",
  "offer",
  "target_audience",
  "channels",
  "formats",
  "core_message",
  "funnel",
  "content_plan",
  "kpi",
  "schedule",
  "cta_destination",
  "asset_authorization",
  "language",
  "brand_rules",
  "confirmed_claims",
  "prohibited_claims",
  "dependencies",
  "notes",
  "sourceChecks",
  "creativePlan",
  "productionPrompts",
  "assetsGenerated",
  "rightsAndConsent",
  "productionRelease",
  "revision",
  "downstream",
  "gateStatus",
  "budget",
]);

function fixedCode(value: unknown): string {
  return typeof value === "string" && /^[A-Z][A-Z0-9_]{2,79}$/.test(value)
    ? value : "FORMAL_WORKFLOW_FAILED";
}

function safeModel(value: unknown): string | null {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,119}$/i.test(value)
    ? value : null;
}

function safeStatus(value: unknown): number | null {
  return Number.isInteger(value) && Number(value) >= 100 && Number(value) <= 599
    ? Number(value) : null;
}

export function safeFormalWorkflowValidationFieldPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const segments = value.split(".");
  if (!segments.length || segments.length > 4 || segments.some((segment) => !SafeValidationFieldNames.has(segment))) {
    return null;
  }
  return segments.join(".");
}

function validationFieldPathFromError(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("issues" in error)) return null;
  const issues = (error as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return null;
  for (const issue of issues) {
    if (!issue || typeof issue !== "object" || !("path" in issue)) continue;
    const path = (issue as { path?: unknown }).path;
    if (!Array.isArray(path) || path.some((segment) => typeof segment !== "string")) continue;
    const safe = safeFormalWorkflowValidationFieldPath(path.join("."));
    if (safe) return safe;
  }
  return null;
}

export function safePersistedFormalWorkflowFailure(value: unknown): FormalWorkflowFailureDiagnostic | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<Record<keyof FormalWorkflowFailureDiagnostic, unknown>>;
  if (!FormalWorkflowFailureStageValues.includes(candidate.stage as FormalWorkflowFailureStage)) return null;
  return {
    stage: candidate.stage as FormalWorkflowFailureStage,
    code: fixedCode(candidate.code),
    httpAttempted: typeof candidate.httpAttempted === "boolean" ? candidate.httpAttempted : null,
    providerHttpStatus: safeStatus(candidate.providerHttpStatus),
    providerModel: safeModel(candidate.providerModel),
    validationFieldPath: safeFormalWorkflowValidationFieldPath(candidate.validationFieldPath),
  };
}

export function attachFormalWorkflowFailure(
  error: unknown,
  input: Partial<FormalWorkflowFailureDiagnostic> & Pick<FormalWorkflowFailureDiagnostic, "stage" | "code">,
): unknown {
  if (!error || (typeof error !== "object" && typeof error !== "function")) return error;
  const current = diagnostics.get(error as object);
  diagnostics.set(error as object, {
    stage: current?.stage ?? input.stage,
    code: current?.code ?? fixedCode(input.code),
    httpAttempted: input.httpAttempted ?? current?.httpAttempted ?? null,
    providerHttpStatus: safeStatus(input.providerHttpStatus ?? current?.providerHttpStatus),
    providerModel: safeModel(input.providerModel ?? current?.providerModel),
    validationFieldPath: safeFormalWorkflowValidationFieldPath(
      input.validationFieldPath ?? current?.validationFieldPath ?? validationFieldPathFromError(error),
    ),
  });
  return error;
}

export function formalWorkflowFailureDiagnostic(error: unknown): FormalWorkflowFailureDiagnostic | null {
  if (!error || (typeof error !== "object" && typeof error !== "function")) return null;
  return diagnostics.get(error as object) ?? null;
}

export function enrichFormalWorkflowFailure(error: unknown, evidence: SafeProviderFailureEvidence): unknown {
  const current=formalWorkflowFailureDiagnostic(error);
  const parseFailure=evidence.providerErrorCode === "INVALID_RESPONSE"
    || evidence.providerErrorCode === "MALFORMED_STRUCTURED_OUTPUT";
  const requestPreflightFailure=evidence.providerErrorCode === "TASK_LIMIT_EXCEEDED"
    || evidence.providerErrorCode === "INVALID_REQUEST";
  return attachFormalWorkflowFailure(error, {
    stage: current?.stage ?? (parseFailure ? "PROVIDER_RESPONSE_PARSE"
      : requestPreflightFailure ? "PROVIDER_REQUEST"
      : evidence.httpAttempted ? "PROVIDER_HTTP" : "PROVIDER_CONFIGURATION"),
    code: current?.code ?? evidence.providerErrorCode ?? "FORMAL_WORKFLOW_FAILED",
    httpAttempted: evidence.httpAttempted ?? current?.httpAttempted ?? null,
    providerHttpStatus: evidence.providerHttpStatus ?? current?.providerHttpStatus ?? null,
    providerModel: evidence.providerModel ?? current?.providerModel ?? null,
    validationFieldPath: current?.validationFieldPath ?? validationFieldPathFromError(error),
  });
}

export interface FormalWorkflowTracePlan {
  failureStage: FormalWorkflowFailureStage | typeof RecoveryGateFailureStage;
  failureCode: string;
  failureOrigin: "CURRENT_REQUEST" | "ROUTING_GATE";
  httpAttempted: boolean | null;
  providerHttpStatus: number | null;
  providerModel: string | null;
  validationFieldPath: string | null;
  priorFailureStage: FormalWorkflowFailureStage | null;
  priorFailureCode: string | null;
  priorValidationFieldPath: string | null;
}

/**
 * Distinguishes a new execution failure from a deterministic recovery gate.
 * Safe routing blocks that are not execution failures intentionally return null.
 */
export function formalWorkflowTracePlan(input: {
  nextAction: string;
  executionAttempted: boolean;
  currentFailure: unknown;
  priorFailure: unknown;
}): FormalWorkflowTracePlan | null {
  const current = safePersistedFormalWorkflowFailure(input.currentFailure);
  if (current) return {
    failureStage: current.stage,
    failureCode: current.code,
    failureOrigin: "CURRENT_REQUEST",
    httpAttempted: current.httpAttempted,
    providerHttpStatus: current.providerHttpStatus,
    providerModel: current.providerModel,
    validationFieldPath: current.validationFieldPath,
    priorFailureStage: null,
    priorFailureCode: null,
    priorValidationFieldPath: null,
  };
  if (input.executionAttempted) return {
    failureStage: "UNKNOWN",
    failureCode: "FORMAL_WORKFLOW_DIAGNOSTIC_UNAVAILABLE",
    failureOrigin: "CURRENT_REQUEST",
    httpAttempted: null,
    providerHttpStatus: null,
    providerModel: null,
    validationFieldPath: null,
    priorFailureStage: null,
    priorFailureCode: null,
    priorValidationFieldPath: null,
  };
  if (input.nextAction !== "RETRY_TASK") return null;
  const prior = safePersistedFormalWorkflowFailure(input.priorFailure);
  return {
    failureStage: RecoveryGateFailureStage,
    failureCode: "EXPLICIT_RETRY_REQUIRED",
    failureOrigin: "ROUTING_GATE",
    httpAttempted: false,
    providerHttpStatus: null,
    providerModel: null,
    validationFieldPath: null,
    priorFailureStage: prior?.stage ?? null,
    priorFailureCode: prior?.code ?? "PRIOR_FAILURE_DIAGNOSTIC_UNAVAILABLE",
    priorValidationFieldPath: prior?.validationFieldPath ?? null,
  };
}
