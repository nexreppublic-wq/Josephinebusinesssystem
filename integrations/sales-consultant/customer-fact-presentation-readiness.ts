import { createLocalCatalogs } from "ai-sales-consultant-master/presentation";

import type {
  FrozenSalesFactType,
  SalesFactSourceEvidence,
  SalesProjectionCompatibilityBridgeResult,
} from "./sales-projection-compatibility-bridge.js";

export const CUSTOMER_FACT_PRESENTATION_CLASSIFICATIONS = [
  "PRESENTABLE",
  "NOT_PUBLICLY_PRESENTED",
  "PENDING",
  "CONFIGURATION_GAP",
  "INCOMPATIBLE_SHAPE",
] as const;

export type CustomerFactPresentationClassification =
  (typeof CUSTOMER_FACT_PRESENTATION_CLASSIFICATIONS)[number];

export type CustomerFactPresentationEvidence = {
  factType: FrozenSalesFactType;
  classification: CustomerFactPresentationClassification;
  reason: "PRESENTATION_PASS" | "FROZEN_TYPE_NOT_PUBLIC" | "FACT_MISSING"
    | "FACT_UNCONFIRMED" | "FACT_PRESENTATION_INCOMPATIBLE";
  sanitizedErrorCode: string | null;
};

export type CustomerFactPresentationReadiness = {
  status: "READY" | "BLOCKED";
  evidence: CustomerFactPresentationEvidence[];
};

type FrozenFact = SalesProjectionCompatibilityBridgeResult["document"]["facts"][number];
type FrozenPresenter = (
  fact: { fact_id: string; fact_type: string; value: unknown },
  catalog: unknown,
  selector?: { question: string } | null,
) => unknown;

function errorCode(error: unknown): string {
  return error instanceof Error && /^[A-Z][A-Z0-9_]*$/.test(error.message)
    ? error.message
    : "UNKNOWN_PRESENTATION_ERROR";
}

async function loadFrozenPresenter(): Promise<FrozenPresenter> {
  const packageEntry = import.meta.resolve("ai-sales-consultant-master");
  const presenterUrl = new URL("../response-runtime/public-facts.mjs", packageEntry);
  const frozenModule = await import(presenterUrl.href) as { presentFact?: FrozenPresenter };
  if (typeof frozenModule.presentFact !== "function") throw new Error("FROZEN_PRESENTER_UNAVAILABLE");
  return frozenModule.presentFact;
}

function sourceEvidence(
  evidence: readonly SalesFactSourceEvidence[],
  factType: FrozenSalesFactType,
): SalesFactSourceEvidence | undefined {
  return evidence.find((item) => item.factType === factType);
}

function faqSelectors(fact: FrozenFact): Array<{ question: string }> | null {
  if (!fact.value || typeof fact.value !== "object" || Array.isArray(fact.value)) return null;
  const entries = (fact.value as Record<string, unknown>).entries;
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const selectors: Array<{ question: string }> = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)
      || typeof (entry as Record<string, unknown>).question !== "string"
      || ((entry as Record<string, unknown>).question as string).trim().length === 0) return null;
    selectors.push({ question: (entry as Record<string, unknown>).question as string });
  }
  return selectors;
}

function isFrozenPublicType(presentFact: FrozenPresenter, factType: FrozenSalesFactType, catalog: unknown): boolean {
  try {
    presentFact({ fact_id: `probe-${factType}`, fact_type: factType, value: {} }, catalog);
    return true;
  } catch (error) {
    return errorCode(error) !== "UNSUPPORTED_PUBLIC_FACT_TYPE";
  }
}

function presentConfirmedFact(presentFact: FrozenPresenter, fact: FrozenFact, catalog: unknown): void {
  if (fact.fact_type !== "FAQ") {
    presentFact(fact, catalog);
    return;
  }
  const selectors = faqSelectors(fact);
  if (!selectors) throw new Error("UNSUPPORTED_PUBLIC_FAQ");
  for (const selector of selectors) presentFact(fact, catalog, selector);
}

export async function assessCustomerFactPresentationReadiness(
  bridge: SalesProjectionCompatibilityBridgeResult,
): Promise<CustomerFactPresentationReadiness> {
  const presentFact = await loadFrozenPresenter();
  const catalogs = createLocalCatalogs() as Record<string, unknown>;
  const catalog = catalogs.en;
  if (!catalog) throw new Error("FROZEN_PRESENTATION_CATALOG_UNAVAILABLE");

  const evidence: CustomerFactPresentationEvidence[] = bridge.document.facts.map((fact) => {
    const factType = fact.fact_type;
    if (!isFrozenPublicType(presentFact, factType, catalog)) {
      return { factType, classification: "NOT_PUBLICLY_PRESENTED", reason: "FROZEN_TYPE_NOT_PUBLIC", sanitizedErrorCode: "UNSUPPORTED_PUBLIC_FACT_TYPE" };
    }
    const source = sourceEvidence(bridge.evidence, factType);
    if (!source || source.projectionState === "UNKNOWN" || source.projectionState === "UNMAPPED"
      || source.projectionState === "CONFIGURATION_GAP") {
      return { factType, classification: "CONFIGURATION_GAP", reason: "FACT_MISSING", sanitizedErrorCode: null };
    }
    if (fact.state !== "CONFIRMED") {
      return { factType, classification: "PENDING", reason: "FACT_UNCONFIRMED", sanitizedErrorCode: null };
    }
    try {
      presentConfirmedFact(presentFact, fact, catalog);
      return { factType, classification: "PRESENTABLE", reason: "PRESENTATION_PASS", sanitizedErrorCode: null };
    } catch (error) {
      return { factType, classification: "INCOMPATIBLE_SHAPE", reason: "FACT_PRESENTATION_INCOMPATIBLE", sanitizedErrorCode: errorCode(error) };
    }
  });
  return {
    status: evidence.some((item) => item.classification === "INCOMPATIBLE_SHAPE") ? "BLOCKED" : "READY",
    evidence,
  };
}
