import type { AdvisoryProviderInputV1 } from "../../../schemas/advisory/v1/advisory-provider.schema.js";

export type AdvisoryBudgetType = "ADS_EVIDENCE" | "BRAND_DIRECTION" | "MARKETING_SYNTHESIS";

export const ADVISORY_PROVIDER_TOKEN_BUDGETS = {
  ADS_EVIDENCE: { target: 24_000, hard: 28_000 },
  // Brand output is text-only, but its complete permissions/claims guardrails
  // are intentionally retained. The production-sized Brain measured 28,323
  // conservative input tokens, so this dedicated ceiling preserves the full
  // safety context without weakening the global provider boundary.
  BRAND_DIRECTION: { target: 32_000, hard: 40_000 },
  MARKETING_SYNTHESIS: { target: 28_000, hard: 32_000 },
} as const;

export interface AdvisoryProviderTokenEstimate {
  estimatedInputTokens: number;
  targetTokens: number;
  hardLimitTokens: number;
  targetExceeded: boolean;
  hardLimitExceeded: boolean;
}

export function conservativeTokenEstimate(value: string): number {
  let cjk = 0;
  let other = 0;
  for (const character of value) {
    if (/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(character)) cjk += 1;
    else other += 1;
  }
  return Math.ceil((cjk + other / 4) * 1.12) + 256;
}

export function estimateAdvisoryProviderInputTokens(input: {
  type: AdvisoryBudgetType;
  instructions: string;
  task: unknown;
  context: AdvisoryProviderInputV1;
  structuredOutputSchema: unknown;
}): AdvisoryProviderTokenEstimate {
  const budget = ADVISORY_PROVIDER_TOKEN_BUDGETS[input.type];
  const serialized = [
    input.instructions,
    JSON.stringify(input.task),
    JSON.stringify(input.context),
    JSON.stringify(input.structuredOutputSchema),
  ].join("\n");
  const estimatedInputTokens = conservativeTokenEstimate(serialized);
  return {
    estimatedInputTokens,
    targetTokens: budget.target,
    hardLimitTokens: budget.hard,
    targetExceeded: estimatedInputTokens > budget.target,
    hardLimitExceeded: estimatedInputTokens > budget.hard,
  };
}

export function assertAdvisoryProviderInputWithinHardLimit(
  estimate: AdvisoryProviderTokenEstimate,
): void {
  if (estimate.hardLimitExceeded) {
    throw new Error(
      `ADVISORY_INPUT_TOKEN_HARD_LIMIT_EXCEEDED:${estimate.estimatedInputTokens}:${estimate.hardLimitTokens}`,
    );
  }
}
