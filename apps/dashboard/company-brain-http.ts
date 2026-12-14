import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

import type { ApplicationDatabase } from "../../database/database.js";
import { PortableCompanyBrainImportError, PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { PortableCompanyBrainReviewError, PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type { CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { PortableCompanyBrainActivationError, PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { PortableCompanyBrainRestoreError, PortableCompanyBrainRestoreService } from "../../core/company-brain/restore/portable-company-brain-restore.service.js";
import { DeploymentConfigurationService } from "../../core/deployment-config/configuration.js";
import { CompanyBrainContentV1Schema } from "../../schemas/company-brain/v1/company-brain-version.schema.js";
import { DashboardBusinessIdentityService } from "./dashboard-business-identity.service.js";
import { DashboardDataService } from "./dashboard-data.service.js";
import { portalImportAllowed } from "../../core/company-brain/editor/dashboard-company-brain-editor.js";

type JsonMap = Record<string, unknown>;

type LatestImportRow = {
  importId: string;
  companyId: string;
  packageId: string;
  packageDigest: string;
  brainRevision: string;
  contractVersion: string;
  producerSchemaVersion: string;
  importedAt: string | Date;
  companyBrainVersionId: string;
  versionNumber: number;
  versionStatus: "DRAFT" | "ACTIVE" | "ARCHIVED";
  content: unknown;
  mappingResult: JsonMap;
  findings: unknown;
};

type ReviewRow = {
  id: string;
  draftDigest: string;
  findingsDigest: string;
  openedBy: string;
  openedAt: string | Date;
  decisionId: string | null;
  decision: "APPROVED" | "REJECTED" | null;
  reviewer: string | null;
  reviewedAt: string | Date | null;
};

type ActivationRow = {
  id: string;
  reviewer: string;
  reviewedAt: string | Date;
  activatedBy: string;
  activatedAt: string | Date;
  previousActiveVersionId: string | null;
};

type VersionHistoryRow = {
  versionId: string;
  versionNumber: number;
  versionStatus: "DRAFT" | "ACTIVE" | "ARCHIVED";
  content: unknown;
  packageId: string;
  packageDigest: string;
  brainRevision: string;
  importedAt: string | Date;
  firstActivatedAt: string | Date | null;
  lastRestoredAt: string | Date | null;
};

const ActivationInputSchema = z.object({
  reviewTargetId: z.string().uuid(),
  companyId: z.string().uuid(),
  packageId: z.string().uuid(),
  packageDigest: z.string().regex(/^[0-9a-f]{64}$/),
  companyBrainVersionId: z.string().uuid(),
  draftDigest: z.string().regex(/^[0-9a-f]{64}$/),
  findingsDigest: z.string().regex(/^[0-9a-f]{64}$/),
  humanConfirmed: z.literal(true),
  replaceActiveConfirmed: z.boolean().default(false),
}).strict();

const VisualIdentityRequestSchema = z.object({
  expectedRevision: z.number().int().positive(),
  humanConfirmed: z.literal(true),
  visualIdentity: z.unknown(),
}).strict();

class DashboardCompanyBrainError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
    this.name = "DashboardCompanyBrainError";
  }
}

function iso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

function failedImportValidation(code: PortableCompanyBrainImportError["code"]) {
  const structureValidation = code === "INVALID_PACKAGE" || code === "UNSUPPORTED_PRODUCER_SCHEMA" ? "FAIL" : "PASS";
  const packageIntegrity = structureValidation === "FAIL" ? "NOT_RUN" : code === "INTEGRITY_MISMATCH" ? "FAIL" : "PASS";
  return {
    overall: "FAIL",
    structureValidation,
    packageIntegrity,
    humanReview: "NOT_AVAILABLE",
    activationReadiness: "BLOCKED",
    existingActiveBrain: "UNCHANGED",
  } as const;
}

export async function readCompanyBrainJson(
  request: AsyncIterable<Buffer | Uint8Array | string>,
  limit = 2_000_000,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of request) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    byteLength += bytes.byteLength;
    if (byteLength > limit) throw new DashboardCompanyBrainError("PACKAGE_TOO_LARGE", "Portable package is too large.", 413);
    chunks.push(bytes);
  }
  const body = Buffer.concat(chunks, byteLength).toString("utf8");
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    throw new DashboardCompanyBrainError("INVALID_JSON", "Portable package is not valid JSON.", 400);
  }
}

function errorResponse(error: unknown) {
  if (error instanceof DashboardCompanyBrainError) return { status: error.status, code: error.code, error: error.message };
  if (error instanceof PortableCompanyBrainImportError) {
    const invalid = new Set(["INVALID_PACKAGE", "UNSUPPORTED_PRODUCER_SCHEMA", "INTEGRITY_MISMATCH", "SECURITY_VIOLATION", "UNKNOWN_QUESTION_ID", "MAPPING_REQUIRED_FIELD_MISSING", "MAPPING_FIELD_CONSTRAINT_FAILED"]);
    return {
      status: invalid.has(error.code) ? 400 : 409,
      code: error.code,
      error: error.message,
      field: error.field,
      maximumLength: error.maximumLength,
      fields: error.fields ? [...error.fields] : null,
      validation: failedImportValidation(error.code),
    };
  }
  if (error instanceof PortableCompanyBrainReviewError || error instanceof PortableCompanyBrainActivationError || error instanceof PortableCompanyBrainRestoreError) {
    return { status: error.code.startsWith("UNAUTHORIZED") ? 401 : 409, code: error.code, error: error.message };
  }
  if (error instanceof z.ZodError) return { status: 400, code: "INVALID_REQUEST", error: "The submitted Company Brain information is invalid." };
  return { status: 409, code: "COMPANY_BRAIN_REQUEST_FAILED", error: "The Company Brain request could not be completed." };
}

function safeFindings(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).map(item => {
    const row = item && typeof item === "object" ? item as JsonMap : {};
    return {
      code: String(row.code ?? "REVIEW_REQUIRED"),
      sourceRefs: Array.isArray(row.sourceRefs) ? row.sourceRefs.map(String).slice(0, 20) : [],
      detail: String(row.detail ?? ""),
    };
  });
}

export class CompanyBrainHttpController {
  readonly identity: DashboardBusinessIdentityService;

  constructor(
    readonly database: ApplicationDatabase,
    readonly authorization: CompanyBrainReviewerAuthorizationPort,
    readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.identity = new DashboardBusinessIdentityService(database, now);
  }

  async authorized(request: IncomingMessage) {
    return Boolean(await this.authorization.authorize(request));
  }

  async state() {
    const [businessIdentity, latestResult] = await Promise.all([
      this.identity.get(),
      this.database.query<LatestImportRow>(
        `SELECT i.id AS "importId",i.company_id AS "companyId",i.package_id AS "packageId",
          i.package_digest AS "packageDigest",i.brain_revision AS "brainRevision",
          i.contract_version AS "contractVersion",i.producer_schema_version AS "producerSchemaVersion",
          i.imported_at AS "importedAt",v.id AS "companyBrainVersionId",
          v.version_number AS "versionNumber",v.status AS "versionStatus",v.content,
          i.mapping_result AS "mappingResult",i.findings
         FROM portable_company_brain_imports i
         JOIN company_brain_versions v ON v.id=i.company_brain_version_id
         ORDER BY i.imported_at DESC,i.id DESC LIMIT 1`,
      ),
    ]);
    const latest = latestResult.rows[0] ?? null;
    if (!latest) return {
      lifecycleStage: businessIdentity.activeBrainVersion ? "ACTIVATED" : "IMPORT",
      latestImport: null,
      businessIdentity,
      versionHistory: await this.versionHistory(),
      verify: await this.verify(businessIdentity),
    };

    const [reviewResult, activationResult] = await Promise.all([
      this.database.query<ReviewRow>(
        `SELECT t.id,t.draft_digest AS "draftDigest",t.findings_digest AS "findingsDigest",
          t.opened_by AS "openedBy",t.opened_at AS "openedAt",d.id AS "decisionId",
          d.decision,d.reviewer,d.reviewed_at AS "reviewedAt"
         FROM portable_company_brain_review_targets t
         LEFT JOIN portable_company_brain_review_decisions d ON d.review_target_id=t.id
         WHERE t.company_brain_version_id=$1 ORDER BY t.opened_at DESC,t.id DESC LIMIT 1`,
        [latest.companyBrainVersionId],
      ),
      this.database.query<ActivationRow>(
        `SELECT id,reviewer,reviewed_at AS "reviewedAt",activated_by AS "activatedBy",
          activated_at AS "activatedAt",previous_active_version_id AS "previousActiveVersionId"
         FROM portable_company_brain_activations WHERE brain_version_id=$1`,
        [latest.companyBrainVersionId],
      ),
    ]);
    const content = CompanyBrainContentV1Schema.parse(latest.content);
    const review = reviewResult.rows[0] ?? null;
    const activation = activationResult.rows[0] ?? null;
    const mappingCounts = latest.mappingResult && typeof latest.mappingResult.mappingCounts === "object"
      ? latest.mappingResult.mappingCounts : {};
    const lifecycleStage = activation || latest.versionStatus === "ACTIVE"
      ? "ACTIVATED"
      : review?.decision === "APPROVED" ? "HUMAN_CONFIRMED" : review ? "REVIEW_REQUIRED" : "VALIDATED";
    return {
      lifecycleStage,
      latestImport: {
        importId: latest.importId,
        companyId: latest.companyId,
        packageId: latest.packageId,
        packageDigest: latest.packageDigest,
        brainRevision: latest.brainRevision,
        contractVersion: latest.contractVersion,
        producerSchemaVersion: latest.producerSchemaVersion,
        importedAt: iso(latest.importedAt),
        companyBrainVersionId: latest.companyBrainVersionId,
        versionNumber: latest.versionNumber,
        versionStatus: latest.versionStatus,
        identity: {
          companyName: content.identity.name,
          description: content.identity.description,
          industry: content.industry,
          marketCount: content.markets.length,
          productCount: content.productsAndServices.length,
          languages: content.languages,
        },
        validation: {
          status: "VALIDATED",
          overall: "PASS",
          structureValidation: "PASS",
          packageIntegrity: "PASS",
          humanReview: review?.decision === "APPROVED" ? "PASS" : review ? "IN_PROGRESS" : "AVAILABLE",
          activationReadiness: review?.decision === "APPROVED" ? "READY" : "BLOCKED",
          processedQuestionCount: Number(latest.mappingResult.processedQuestionCount ?? 0),
          mappingCounts,
          findings: safeFindings(latest.findings),
        },
        review: review ? {
          id: review.id,
          draftDigest: review.draftDigest,
          findingsDigest: review.findingsDigest,
          openedBy: review.openedBy,
          openedAt: iso(review.openedAt),
          decisionId: review.decisionId,
          decision: review.decision,
          reviewer: review.reviewer,
          reviewedAt: iso(review.reviewedAt),
        } : null,
        activation: activation ? {
          id: activation.id,
          reviewer: activation.reviewer,
          reviewedAt: iso(activation.reviewedAt),
          activatedBy: activation.activatedBy,
          activatedAt: iso(activation.activatedAt),
          previousActiveVersionId: activation.previousActiveVersionId,
        } : null,
        replacingActiveVersion: Boolean(businessIdentity.activeBrainVersionId
          && businessIdentity.activeBrainVersionId !== latest.companyBrainVersionId),
      },
      businessIdentity,
      versionHistory: await this.versionHistory(),
      verify: await this.verify(businessIdentity),
    };
  }

  async versionHistory() {
    const versions = await this.database.query<VersionHistoryRow>(
      `SELECT v.id AS "versionId",v.version_number AS "versionNumber",v.status AS "versionStatus",v.content,
        i.package_id AS "packageId",i.package_digest AS "packageDigest",i.brain_revision AS "brainRevision",
        i.imported_at AS "importedAt",a.activated_at AS "firstActivatedAt",
        (SELECT max(r.restored_at) FROM portable_company_brain_restorations r
         WHERE r.resulting_active_version_id=v.id) AS "lastRestoredAt"
       FROM company_brain_versions v
       JOIN portable_company_brain_imports i ON i.company_brain_version_id=v.id
       LEFT JOIN portable_company_brain_activations a ON a.brain_version_id=v.id
       ORDER BY v.version_number DESC`,
    );
    const companyId = versions.rows[0]
      ? (await this.database.query<{ companyId: string }>(
        "SELECT company_brain_id AS \"companyId\" FROM company_brain_versions WHERE id=$1",
        [versions.rows[0].versionId],
      )).rows[0]?.companyId
      : null;
    const restores = companyId
      ? await new PortableCompanyBrainRestoreService(this.database, this.authorization, { now: this.now }).history(companyId)
      : [];
    return versions.rows.map((version) => {
      const content = CompanyBrainContentV1Schema.parse(version.content);
      const restore = restores.find(row => row.sourceBrainVersionId === version.versionId && !row.restorationId) ?? null;
      return {
        versionId: version.versionId,
        versionNumber: version.versionNumber,
        versionStatus: version.versionStatus,
        displayName: content.identity.name,
        packageId: version.packageId,
        packageDigest: version.packageDigest,
        brainRevision: version.brainRevision,
        importedAt: iso(version.importedAt),
        activatedAt: iso(version.lastRestoredAt ?? version.firstActivatedAt),
        restore: restore ? {
          id: restore.id,
          sourceBrainDigest: restore.sourceBrainDigest,
          openedAt: iso(restore.openedAt),
          decision: restore.decision,
          reviewedAt: iso(restore.reviewedAt),
        } : null,
      };
    });
  }

  async verify(businessIdentity: Awaited<ReturnType<DashboardBusinessIdentityService["get"]>>) {
    const employees = await new DashboardDataService(this.database, this.now).employees();
    const providerConnected = employees.every(employee => employee.readiness.provider === "CONNECTED");
    const companyBrainActive = Boolean(businessIdentity.activeBrainVersionId);
    return {
      openAI: providerConnected ? "CONNECTED" : "NOT_CONNECTED",
      companyBrain: companyBrainActive ? "ACTIVE" : "NOT_CONFIGURED",
      brandTheme: businessIdentity.brandThemeStatus,
      employees: Object.fromEntries(employees.map(employee => [employee.agentId,
        providerConnected && companyBrainActive && employee.registryStatus === "LIVE" && employee.implementationStatus === "READY"
          ? "READY" : "NOT_READY"])),
      ready: providerConnected && companyBrainActive
        && employees.length === 4
        && employees.every(employee => employee.registryStatus === "LIVE" && employee.implementationStatus === "READY"),
    };
  }

  async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    const path = url.pathname;
    const relevant = path === "/api/company-brain/lifecycle" || path === "/api/company-brain/import"
      || path === "/api/company-brain/review" || path === "/api/company-brain/activate"
      || path === "/api/business-identity" || path === "/api/business-identity/visual"
      || /^\/api\/company-brain\/review\/[0-9a-f-]+\/decision$/i.test(path)
      || /^\/api\/company-brain\/versions\/[0-9a-f-]+\/restore-review$/i.test(path)
      || /^\/api\/company-brain\/restore\/[0-9a-f-]+\/(decision|activate)$/i.test(path);
    if (!relevant) return false;

    try {
      if (request.method === "GET" && path === "/api/company-brain/lifecycle") {
        sendJson(response, 200, await this.state()); return true;
      }
      if (request.method === "GET" && path === "/api/business-identity") {
        sendJson(response, 200, await this.identity.get()); return true;
      }
      if (!["POST", "PUT"].includes(request.method ?? "") || !await this.authorized(request)) {
        sendJson(response, 401, { code: "UNAUTHORIZED_REVIEWER", error: "Student workspace owner authentication is required." }); return true;
      }
      if (request.method === "POST" && path === "/api/company-brain/import") {
        const raw = await readCompanyBrainJson(request);
        // The Dashboard is the source of truth once edited there: a Portal file needs explicit replace confirmation.
        if (!await portalImportAllowed(this.database, raw, url.searchParams.get("replaceDashboardEdits") === "1")) {
          throw new DashboardCompanyBrainError("COMPANY_BRAIN_DASHBOARD_EDITS_WOULD_BE_REPLACED", "This Portal file would replace the Company Brain edits made in the Dashboard.");
        }
        await new PortableCompanyBrainImportService(this.database, { now: this.now }).stage(raw);
        sendJson(response, 201, await this.state()); return true;
      }
      if (request.method === "POST" && path === "/api/company-brain/review") {
        const input = z.object({ companyBrainVersionId: z.string().uuid() }).strict().parse(await readCompanyBrainJson(request));
        const existing = await this.database.query<{id:string;decision:string|null}>(
          `SELECT t.id,d.decision FROM portable_company_brain_review_targets t
           LEFT JOIN portable_company_brain_review_decisions d ON d.review_target_id=t.id
           WHERE t.company_brain_version_id=$1 ORDER BY t.opened_at DESC,t.id DESC LIMIT 1`,
          [input.companyBrainVersionId],
        );
        if (!existing.rows[0] || existing.rows[0].decision) {
          await new PortableCompanyBrainReviewService(this.database, this.authorization, { now: this.now })
            .openReview(input.companyBrainVersionId, request);
        }
        sendJson(response, 201, await this.state()); return true;
      }
      const decisionMatch = path.match(/^\/api\/company-brain\/review\/([0-9a-f-]+)\/decision$/i);
      if (request.method === "POST" && decisionMatch?.[1]) {
        const input = z.object({ expectedDraftDigest: z.string().regex(/^[0-9a-f]{64}$/), decision: z.enum(["APPROVED", "REJECTED"]), humanConfirmed: z.literal(true) }).strict().parse(await readCompanyBrainJson(request));
        await new PortableCompanyBrainReviewService(this.database, this.authorization, { now: this.now }).recordDecision({
          reviewTargetId: decisionMatch[1], expectedDraftDigest: input.expectedDraftDigest, decision: input.decision,
        }, request);
        sendJson(response, 200, await this.state()); return true;
      }
      if (request.method === "POST" && path === "/api/company-brain/activate") {
        const input = ActivationInputSchema.parse(await readCompanyBrainJson(request));
        const current = await this.identity.get();
        if (current.activeBrainVersionId && current.activeBrainVersionId !== input.companyBrainVersionId && !input.replaceActiveConfirmed) {
          throw new DashboardCompanyBrainError("ACTIVE_REPLACEMENT_CONFIRMATION_REQUIRED", "Replacing the current ACTIVE Company Brain requires explicit Human confirmation.");
        }
        const { humanConfirmed: _humanConfirmed, replaceActiveConfirmed: _replaceActiveConfirmed, ...activationInput } = input;
        await new PortableCompanyBrainActivationService(this.database, this.authorization, { now: this.now }).activate(activationInput, request);
        sendJson(response, 200, await this.state()); return true;
      }
      const restoreReviewMatch = path.match(/^\/api\/company-brain\/versions\/([0-9a-f-]+)\/restore-review$/i);
      if (request.method === "POST" && restoreReviewMatch?.[1]) {
        await new PortableCompanyBrainRestoreService(this.database, this.authorization, { now: this.now })
          .openReview(restoreReviewMatch[1], request);
        sendJson(response, 201, await this.state()); return true;
      }
      const restoreDecisionMatch = path.match(/^\/api\/company-brain\/restore\/([0-9a-f-]+)\/decision$/i);
      if (request.method === "POST" && restoreDecisionMatch?.[1]) {
        const input = z.object({
          expectedSourceBrainDigest: z.string().regex(/^[0-9a-f]{64}$/),
          decision: z.enum(["APPROVED", "REJECTED"]),
          humanConfirmed: z.literal(true),
        }).strict().parse(await readCompanyBrainJson(request));
        await new PortableCompanyBrainRestoreService(this.database, this.authorization, { now: this.now })
          .recordDecision({
            restoreTargetId: restoreDecisionMatch[1],
            expectedSourceBrainDigest: input.expectedSourceBrainDigest,
            decision: input.decision,
          }, request);
        sendJson(response, 200, await this.state()); return true;
      }
      const restoreActivateMatch = path.match(/^\/api\/company-brain\/restore\/([0-9a-f-]+)\/activate$/i);
      if (request.method === "POST" && restoreActivateMatch?.[1]) {
        z.object({ humanConfirmed: z.literal(true) }).strict().parse(await readCompanyBrainJson(request));
        await new PortableCompanyBrainRestoreService(this.database, this.authorization, { now: this.now })
          .activate(restoreActivateMatch[1], request);
        sendJson(response, 200, await this.state()); return true;
      }
      if (request.method === "PUT" && path === "/api/business-identity/visual") {
        const input = VisualIdentityRequestSchema.parse(await readCompanyBrainJson(request, 1_000_000));
        const reviewer = await this.authorization.authorize(request);
        if (!reviewer) throw new DashboardCompanyBrainError("UNAUTHORIZED_REVIEWER", "Student workspace owner authentication is required.", 401);
        await new DeploymentConfigurationService(this.database).saveHumanConfirmedVisualIdentity(
          input.visualIdentity, input.expectedRevision, reviewer.reviewerId, this.now(),
        );
        sendJson(response, 200, { businessIdentity: await this.identity.get() }); return true;
      }
      sendJson(response, 405, { code: "METHOD_NOT_ALLOWED", error: "Method not allowed." }); return true;
    } catch (error) {
      const detail = errorResponse(error);
      const { status, ...body } = detail;
      sendJson(response, status, body);
      return true;
    }
  }
}
