import { assertCredentialFree, deepFreeze } from "../../../core/workflow/safety.mjs";

const STUDENT_ACTIONS = Object.freeze({
  CAMPAIGN: "SANDBOX_CREATE_CAMPAIGN_PAUSED",
  AD_SET: "SANDBOX_CREATE_ADSET_PAUSED",
  CREATIVE: "SANDBOX_CREATE_CREATIVE",
  AD: "SANDBOX_CREATE_AD_PAUSED",
});

const IMPLEMENTATION_EVIDENCE = Object.freeze({
  CAMPAIGN: "VERIFIED_REAL_SANDBOX",
  AD_SET: "VERIFIED_REAL_SANDBOX",
  CREATIVE: "RUNTIME_NOT_VERIFIED_PAGE_AND_MEDIA_DEPENDENCIES_UNAVAILABLE",
  AD: "RUNTIME_NOT_VERIFIED_UPSTREAM_CREATIVE_UNAVAILABLE",
});

export function createStudentMetaCapabilityProfiles(deploymentAssessment) {
  assertCredentialFree(deploymentAssessment);
  if (deploymentAssessment?.assessmentType !== "STUDENT_DEPLOYMENT_READINESS"
    || deploymentAssessment?.studentOwned !== true
    || deploymentAssessment?.independentEnvironment !== true
    || deploymentAssessment?.centralizedServiceUsed !== false
    || deploymentAssessment?.permissionMode !== "READ_PREPARE"
    || deploymentAssessment?.deploymentCapabilityStatus !== "UNVERIFIED_THIS_DEPLOYMENT"
    || deploymentAssessment?.executeEnabled !== false
    || deploymentAssessment?.productionWriteAllowed !== false
    || deploymentAssessment?.activationAllowed !== false
    || deploymentAssessment?.liveDeliveryAllowed !== false
    || deploymentAssessment?.realSpendAllowed !== false) {
    throw capabilityFailure("STUDENT_DEPLOYMENT_ASSESSMENT_INVALID");
  }

  const profile = (objectType) => deepFreeze({
    platform: "META_ADS",
    objectType,
    allowedAction: STUDENT_ACTIONS[objectType],
    implementationEvidenceStatus: IMPLEMENTATION_EVIDENCE[objectType],
    deploymentEvidenceStatus: "UNVERIFIED_THIS_DEPLOYMENT",
    deploymentTargetReference: deploymentAssessment.selectedAccountReference,
    runtimeVerified: false,
    executionAllowed: false,
    prepareOnly: true,
    productionAllowed: false,
    activationAllowed: false,
    realSpendAllowed: false,
    humanAuthorizationStatus: "NOT_ISSUED",
  });

  return deepFreeze({
    CAMPAIGN: profile("CAMPAIGN"),
    AD_SET: profile("AD_SET"),
    CREATIVE: profile("CREATIVE"),
    AD: profile("AD"),
  });
}

function capabilityFailure(category) {
  const error = new Error(category);
  error.name = "StudentCapabilityError";
  error.category = category;
  return error;
}
