// Approved standard-tier estimate basis. Unknown models / tiers remain unreconciled.
const standardTokenRates: ReadonlyArray<{
  modelPrefix: string;
  inputPerMillionUsd: number;
  cachedInputPerMillionUsd: number;
  outputPerMillionUsd: number;
}> = [
  { modelPrefix: 'gpt-6-luna',inputPerMillionUsd:.1,cachedInputPerMillionUsd:.01,outputPerMillionUsd:.5 },
  { modelPrefix: 'gpt-5.6-terra',inputPerMillionUsd:2,cachedInputPerMillionUsd:.2,outputPerMillionUsd:12 },
  { modelPrefix: "gpt-5.6-sol", inputPerMillionUsd: 4, cachedInputPerMillionUsd: 0.4, outputPerMillionUsd: 20 },
  { modelPrefix: "gpt-5.4-mini", inputPerMillionUsd: 0.75, cachedInputPerMillionUsd: 0.075, outputPerMillionUsd: 4.5 },
];

function ratesFor(model: string) {
  // Only exact aliases and dated snapshots; arbitrary lookalike model names are unknown.
  return standardTokenRates.find(({ modelPrefix }) => model === modelPrefix
    || new RegExp(`^${modelPrefix}-\\d{4}-\\d{2}-\\d{2}$`).test(model));
}

export function providerUsagePricingBasis(model: string, serviceTier?: string | null): string | null {
  if (serviceTier && serviceTier !== "default") return null;
  const rates = ratesFor(model);
  return rates
    ? `USD per 1M tokens: input ${rates.inputPerMillionUsd}, cached input ${rates.cachedInputPerMillionUsd}, output ${rates.outputPerMillionUsd}`
    : null;
}

export function estimateProviderUsageCost(metrics:{model:string;serviceTier?:string|null;inputTokens:number;cachedInputTokens:number;cacheWriteTokens?:number|null;outputTokens:number}):number|null{
  if (metrics.serviceTier && metrics.serviceTier !== "default") return null;
  const rates = ratesFor(metrics.model);
  if (!rates) return null;
  // undefined preserves the older aggregate estimate contract. Runtime explicitly
  // supplies null when cache-write evidence is unavailable, rather than asserting zero.
  if (metrics.cacheWriteTokens === null && rates.modelPrefix !== "gpt-5.4-mini") return null;
  const written = metrics.cacheWriteTokens ?? 0;
  if (![metrics.inputTokens,metrics.cachedInputTokens,written,metrics.outputTokens].every(n=>Number.isSafeInteger(n)&&n>=0)
    || metrics.cachedInputTokens+written>metrics.inputTokens) return null;
  if (rates.modelPrefix === "gpt-5.4-mini" && written !== 0) return null;
  const long = rates.modelPrefix !== "gpt-5.4-mini" && metrics.inputTokens > 272_000;
  const inputRate = rates.inputPerMillionUsd * (long ? 2 : 1);
  const cachedRate = rates.cachedInputPerMillionUsd * (long ? 2 : 1);
  const outputRate = rates.outputPerMillionUsd * (long ? 1.5 : 1);
  return Number((((metrics.inputTokens-metrics.cachedInputTokens-written)*inputRate
    +metrics.cachedInputTokens*cachedRate + written*inputRate*1.25
    +metrics.outputTokens*outputRate)/1_000_000).toFixed(8));
}
