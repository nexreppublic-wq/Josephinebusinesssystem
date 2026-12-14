export const OPENAI_OWNER_UAT_MODEL = "gpt-5.6-sol";
import {studentDefaultModel,modelAgentForSchema} from './student-model-catalog.js';
export const OPENAI_CONNECTION_TEST_MODEL = 'gpt-6-luna';
export const OPENAI_STANDARD_RUNTIME_MODEL = 'gpt-6-luna';
export const OPENAI_SALES_RUNTIME_MODEL = 'gpt-6-luna';
export function productModelDefaultForSchema(name:string){return studentDefaultModel(modelAgentForSchema(name));}

// Candidate policy is opt-in; no deployment default or quality lock is changed.
const routineDraftSchemas = new Set(["marketing_campaign_brief_v1", "brand_creative_package_v1"]);
export function openAICostCandidateDefault(
  structuredOutputName: string,
  environment: Readonly<Record<string, string | undefined>>,
  existingDefault: string,
): string {
  const policy = environment.AI_COST_POLICY?.trim();
  if (policy && policy !== "quality" && policy !== "balanced-preview") throw new Error("AI_COST_POLICY_INVALID");
  // Explicit model selection / a unified quality lock always take precedence.
  if (policy !== "balanced-preview" || environment.AI_MODEL_NAME?.trim()
    || environment.OPENAI_UNIFIED_MODEL_POLICY?.trim()) return existingDefault;
  // Classification must be explicit per scoped executor/workload. Missing or
  // complex classification retains quality; never infer complexity from prose.
  const taskClass = environment.AI_COST_TASK_CLASS?.trim();
  if (taskClass && taskClass !== "ordinary-draft" && taskClass !== "complex") throw new Error("AI_COST_TASK_CLASS_INVALID");
  if (taskClass !== "ordinary-draft") return existingDefault;
  return routineDraftSchemas.has(structuredOutputName.trim().toLowerCase()) ? "gpt-5.4-mini" : existingDefault;
}

export const OpenAIReasoningEfforts = ["low", "medium", "high"] as const;
export type OpenAIReasoningEffort = typeof OpenAIReasoningEfforts[number];

/**
 * Owner UAT keeps one quality model while preserving workload-appropriate
 * reasoning. Unknown structured tasks fail toward the safe medium default;
 * no model fallback is performed here or in the provider adapter.
 */
export function openAIReasoningEffortFor(structuredOutputName: string): OpenAIReasoningEffort {
  const name = structuredOutputName.trim().toLowerCase();
  if (name === "connection_test" || name === "sales_grounded_reply_v1") return "low";
  if (
    name === "ads_setup_package_v1"
    || name === "sales_semantic_safety_v1"
    || name === "owner_strategy_marketing_synthesis_v1"
  ) return "high";
  return "medium";
}

export function resolveOpenAIModelForEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  defaultModel = OPENAI_STANDARD_RUNTIME_MODEL,
): string {
  const lock = environment.OPENAI_UNIFIED_MODEL_POLICY?.trim();
  const override = environment.AI_MODEL_NAME?.trim();
  if (lock && lock !== OPENAI_OWNER_UAT_MODEL) throw new Error("OPENAI_UNIFIED_MODEL_POLICY_INVALID");
  if (lock && override && override !== lock) throw new Error("OPENAI_MODEL_OVERRIDE_CONFLICT");
  return lock || override || defaultModel;
}

export function isRequestedOpenAIModel(responseModel: string, requestedModel: string): boolean {
  return responseModel === requestedModel || responseModel.startsWith(`${requestedModel}-`);
}
