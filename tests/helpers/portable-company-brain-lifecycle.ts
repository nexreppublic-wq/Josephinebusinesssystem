import { randomUUID } from "node:crypto";

import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";

const syntheticFixture = createSyntheticCompanyBrainFixture();

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

class TestOwnerAuthorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === "portable-test-owner"
      ? { workspaceId: this.workspaceId, reviewerId: "portable-test-owner", authority: "WORKSPACE_OWNER" }
      : null;
  }
}

function setAnswer(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue, knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  if (!module) throw new Error(`Synthetic Portable Company Brain module is missing: ${moduleId}`);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

export async function activateSyntheticPortableCompanyBrain(
  database: ApplicationDatabase,
  companyId: string,
  options: {
    revision?: string;
    packageId?: string;
    now?: string;
    businessName?: string;
    preparePackage?: (value: PortableCompanyBrainPackageV1) => void;
  } = {},
) {
  const now = options.now ?? "2026-09-15T00:00:00.000Z";
  const value = structuredClone(syntheticFixture) as MutablePackage;
  value.companyId = companyId;
  value.packageId = options.packageId ?? randomUUID();
  value.brainRevision = options.revision ?? "1";
  setAnswer(value, "foundation", "business_name", options.businessName ?? "Synthetic Runtime Company");
  setAnswer(value, "foundation", "business_intro", "Synthetic runtime binding fixture only.");
  setAnswer(value, "foundation", "industry", "Professional education");
  setAnswer(value, "emp_sales", "s_followup", { enabled: true, intervals_minutes: [1440], max_attempts: 1,
    stop_lead_stages: ["HUMAN_TAKEOVER"], reset_attempts_on_customer_message: true }, "operating");
  options.preparePackage?.(value);
  value.integrity.digest = digestPortableCompanyBrainPackage(value);

  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  const authorization = new TestOwnerAuthorization(workspaceId);
  const draft = await new PortableCompanyBrainImportService(database, { now: () => now }).stage(value);
  const reviews = new PortableCompanyBrainReviewService(database, authorization, { now: () => now });
  const review = await reviews.openReview(draft.companyBrainVersionId, "portable-test-owner");
  await reviews.recordDecision({ reviewTargetId: review.id, expectedDraftDigest: review.draftDigest, decision: "APPROVED" }, "portable-test-owner");
  await new PortableCompanyBrainActivationService(database, authorization, { now: () => now }).activate({
    reviewTargetId: review.id,
    companyId: review.companyId,
    packageId: review.packageId,
    packageDigest: review.packageDigest,
    companyBrainVersionId: review.companyBrainVersionId,
    draftDigest: review.draftDigest,
    findingsDigest: review.findingsDigest,
  }, "portable-test-owner");
  return { packageValue: value, draft, review };
}
