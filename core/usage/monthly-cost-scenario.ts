import { estimateProviderUsageCost } from "./provider-cost.js";

// Workload estimate only, not an invoice or an enforced spend ceiling.
export function monthlyCostScenario(rows: ReadonlyArray<{
  calls: number; model: string; inputTokens: number; cachedInputTokens: number;
  cacheWriteTokens: number; outputTokens: number;
}>, monthlyBudgetUsd = 20) {
  if (!Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd <= 0) throw new Error("INVALID_BUDGET");
  let calls = 0, estimatedCostUsd = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.calls) || row.calls < 0) throw new Error("INVALID_CALL_COUNT");
    const cost = estimateProviderUsageCost(row);
    if (cost === null) return { status: "NOT_VERIFIED" as const, estimatedCostUsd: null, hardLimit: false };
    calls += row.calls; estimatedCostUsd += cost * row.calls;
  }
  return { status: "SCENARIO_ONLY" as const, calls, estimatedCostUsd: Number(estimatedCostUsd.toFixed(8)),
    monthlyBudgetUsd, withinTarget: estimatedCostUsd <= monthlyBudgetUsd, hardLimit: false };
}
