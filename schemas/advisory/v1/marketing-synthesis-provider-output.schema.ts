import { z } from "zod";

import { SchemaVersionV1Schema } from "../../common/v1/common.schema.js";
import {
  AdvisoryWorkingLanguageSchema,
  OwnerStrategyAnswerV1Schema,
} from "./owner-strategy-answer.schema.js";

/**
 * Provider-owned business content only. Authoritative IDs, package versions,
 * source provenance, run/session relations, digests, timestamps, and mutation
 * flags are intentionally absent and are bound by the application after the
 * model response validates.
 */
export const MarketingSynthesisProviderAnswerV1Schema = OwnerStrategyAnswerV1Schema.omit({
  sessionId: true,
  contributors: true,
  synthesisInputDigestSha256: true,
  sourceReferences: true,
  metaEvidence: true,
  companyBrainVersion: true,
  generatedAt: true,
  campaignMutationExecuted: true,
  taskMutationExecuted: true,
  approvalCreated: true,
  metaActionsExecuted: true,
}).strict();

export const MarketingSynthesisProviderOutputV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    workingLanguage: AdvisoryWorkingLanguageSchema,
    answer: MarketingSynthesisProviderAnswerV1Schema,
  })
  .strict();

export type MarketingSynthesisProviderOutputV1 = z.infer<
  typeof MarketingSynthesisProviderOutputV1Schema
>;
