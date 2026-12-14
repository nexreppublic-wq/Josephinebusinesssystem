import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

import type { ApplicationDatabase } from "../../../database/database.js";
import {
  OwnerStrategyContextV1Schema,
  type OwnerStrategyContextV1,
} from "../../../schemas/advisory/v1/owner-strategy-context.schema.js";
import {
  OwnerStrategyContextSourceV1Schema,
  OwnerStrategyRunV1Schema,
  OwnerStrategySessionV1Schema,
} from "../../../schemas/advisory/v1/owner-strategy-session.schema.js";
import { CompanyBrainVersionV1Schema } from "../../../schemas/company-brain/v1/company-brain-version.schema.js";
import { MetaPerformanceSnapshotV1Schema, type MetaPerformanceSnapshot } from "../../../schemas/meta/v1/meta.schema.js";
import { MetaRepository } from "../../../integrations/meta-ads/repository.js";
import { dateRangeForPreset } from "../../../integrations/meta-ads/performance-service.js";
import { assertNoSecrets } from "../../agent-runtime/secret-guard.js";
import { DeploymentConfigurationService } from "../../deployment-config/configuration.js";
import { resolveWorkingLanguage } from "../../deployment-config/working-language.js";
import { isMetaRelevantAdvisory, requestedMetaPreset } from "../intent/owner-advisory-intent.js";
import { SqlOwnerStrategyRepository } from "../repositories/sql-owner-strategy.repository.js";
import type { PreparedOwnerStrategySession } from "../repositories/owner-strategy.repository.js";
import { buildMetaAdvisoryEvidenceProjection } from "./meta-advisory-evidence-projection.service.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../company-brain/active-company-brain-resolver.js";

const PrepareOwnerStrategyContextInputSchema = z
  .object({
    requestId: z.uuid(),
    conversationId: z.uuid(),
    requestMessageId: z.uuid(),
    ownerQuestion: z.string().trim().min(1).max(10_000),
    workingPreferences: z.array(z.object({
      preferenceId: z.uuid(),
      versionId: z.uuid(),
      versionNumber: z.number().int().positive(),
      scope: z.enum(["GLOBAL", "MARKETING", "BRAND", "ADS", "SALES", "WORKFLOW"]),
      instruction: z.string().trim().min(1).max(4_000),
    }).strict()).max(50).optional().default([]),
  })
  .strict();

export type PrepareOwnerStrategyContextInput = z.input<
  typeof PrepareOwnerStrategyContextInputSchema
>;

export interface PreparedOwnerStrategyContextResult extends PreparedOwnerStrategySession {
  duplicate: boolean;
}

export class OwnerStrategyContextError extends Error {
  constructor(readonly code: string) {
    super(`Owner Strategy context could not be prepared (${code}).`);
    this.name = "OwnerStrategyContextError";
  }
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

export function advisoryDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalValue(value))).digest("hex");
}

const technicalOrSensitive =
  /(?:stack\s*trace|providerTransport|authorization\s*:|api[_ -]?key|access[_ -]?token|client[_ -]?secret|credential|\.env\b|filesystem|sql\s+(?:error|state)|debug\s+trace)/i;

function safeConversationContent(content: string): boolean {
  if (technicalOrSensitive.test(content)) return false;
  try {
    assertNoSecrets(content, "Owner Strategy conversation context");
    return true;
  } catch {
    return false;
  }
}

const businessTerms = [
  "business",
  "marketing",
  "campaign",
  "content",
  "ads",
  "advertising",
  "brand",
  "customer",
  "sales",
  "推广",
  "营销",
  "广告",
  "投放",
  "内容",
  "品牌",
  "客户",
  "销售",
  "策略",
];

function relevanceScore(content: string, ownerQuestion: string): number {
  const normalized = content.toLowerCase();
  const question = ownerQuestion.toLowerCase();
  return businessTerms.reduce(
    (score, term) => score + (normalized.includes(term) ? 1 : 0) +
      (normalized.includes(term) && question.includes(term) ? 3 : 0),
    0,
  );
}

function metaLeadSafety(snapshot: MetaPerformanceSnapshot) {
  const verifiedLeadRows = snapshot.entities.filter(
    (entity) =>
      entity.metrics.leads.value !== null &&
      entity.metrics.leads.provenance !== "UNAVAILABLE" &&
      entity.metrics.leads.source?.includes("|verified:"),
  );
  const verifiedCplRows = verifiedLeadRows.filter(
    (entity) =>
      entity.metrics.cpl.value !== null && entity.metrics.cpl.provenance !== "UNAVAILABLE",
  );
  return {
    leadsAvailable: verifiedLeadRows.length > 0,
    cplAvailable: verifiedCplRows.length > 0,
    rule: "Only an explicitly verified stored Lead action mapping may expose Leads or CPL.",
    genericResultsRenamedAsLeads: false as const,
  };
}

function freshness(capturedAt: string, now: string): "FRESH" | "STALE" {
  const ageMs = new Date(now).getTime() - new Date(capturedAt).getTime();
  return ageMs <= 48 * 60 * 60 * 1_000 ? "FRESH" : "STALE";
}

interface MessageRow {
  messageId: string;
  senderType: "HUMAN" | "AGENT" | "SYSTEM";
  senderId: string | null;
  content: string;
  createdAt: string;
}

export class OwnerStrategyContextService {
  constructor(
    readonly database: ApplicationDatabase,
    readonly now: () => string = () => new Date().toISOString(),
    readonly generateId: () => string = randomUUID,
  ) {}

  async prepare(raw: PrepareOwnerStrategyContextInput): Promise<PreparedOwnerStrategyContextResult> {
    const input = PrepareOwnerStrategyContextInputSchema.parse(raw);
    const repository = new SqlOwnerStrategyRepository(this.database);
    const existing = await repository.findPreparedByRequestId(input.requestId);
    if (existing) return { ...existing, duplicate: true };

    const request = await this.#request(input);
    const brain = await this.#activeCompanyBrain();
    const configSnapshot = await new DeploymentConfigurationService(this.database).snapshot();
    if (configSnapshot.revision < 1) throw new OwnerStrategyContextError("CONFIGURATION_MISSING");
    const workingLanguage = resolveWorkingLanguage({
      instruction: input.ownerQuestion,
      defaultLanguage: configSnapshot.content.language.aiWorking,
      userRequest: input.ownerQuestion,
    }).language;
    const now = this.now();
    const sessionId = this.generateId();
    const runId = this.generateId();
    const messages = await this.#conversationMessages(
      input.conversationId,
      input.requestMessageId,
      input.ownerQuestion,
    );
    const meta = await this.#metaContext(
      input.ownerQuestion,
      configSnapshot.content.profile.timezone ?? "",
      now,
    );
    const pendingApprovals = await this.#pendingApprovals();
    const configurationContext = {
      revision: configSnapshot.revision,
      interfaceLanguage: configSnapshot.content.language.interface,
      aiWorkingLanguage: configSnapshot.content.language.aiWorking,
      businessCurrency: configSnapshot.content.business.currency,
      providerBillingCurrency: configSnapshot.content.usage.currency,
      timezone: configSnapshot.content.profile.timezone || null,
      workspaceId: meta.workspaceId,
    };

    const sourceReferences: OwnerStrategyContextV1["sourceReferences"] = [
      this.#source("OWNER_MESSAGE", input.requestMessageId, "OWNER_SUBMITTED", {
        content: input.ownerQuestion,
        createdAt: request.createdAt,
      }, now),
      this.#source("COMPANY_BRAIN_VERSION", brain.id, "ACTIVE_VERSION_PINNED", {
        versionNumber: brain.versionNumber,
        checksumSha256: brain.checksumSha256,
        content: brain.content,
      }, now),
      this.#source(
        "DEPLOYMENT_CONFIGURATION",
        `deployment-configuration:${configSnapshot.revision}`,
        "DEPLOYMENT_SETTING",
        configurationContext,
        now,
      ),
      ...messages.map((message) =>
        this.#source(
          "CONVERSATION_MESSAGE",
          message.messageId,
          "CURRENT_AI_TEAM_CONVERSATION",
          message,
          now,
        ),
      ),
      ...(meta.snapshot
        ? [
            this.#source(
              "META_PERFORMANCE_SNAPSHOT" as const,
              meta.snapshot.snapshotId,
              "SAVED_REAL_META_SNAPSHOT",
              meta.snapshot,
              now,
            ),
          ]
        : []),
      ...input.workingPreferences.map((preference) =>
        this.#source(
          "AGENT_WORKING_PREFERENCE",
          preference.versionId,
          "HUMAN_CONFIRMED_ACTIVE_VERSION",
          preference,
          now,
        ),
      ),
    ];

    const contextWithoutDigest = {
      schemaVersion: "1.0.0" as const,
      sessionId,
      runId,
      ownerQuestion: {
        messageId: input.requestMessageId,
        content: input.ownerQuestion,
        digestSha256: advisoryDigest(input.ownerQuestion),
      },
      workspace: {
        workspaceId: meta.workspaceId,
        deploymentConfigurationRevision: configSnapshot.revision,
        interfaceLanguage: configSnapshot.content.language.interface,
        aiWorkingLanguage: workingLanguage,
        businessCurrency: configSnapshot.content.business.currency,
        providerBillingCurrency: configSnapshot.content.usage.currency,
      },
      companyBrain: {
        companyBrainId: brain.companyBrainId,
        versionId: brain.id,
        versionNumber: brain.versionNumber,
        checksumSha256: brain.checksumSha256,
        content: brain.content,
      },
      workingPreferences: input.workingPreferences,
      conversation: { conversationId: input.conversationId, messages },
      metaEvidence: meta.evidence,
      metaPayload: meta.payload,
      metaEvidenceProjection: meta.projection,
      pendingApprovals,
      sourceReferences,
    };
    const digestMaterial = {
      ownerQuestion: contextWithoutDigest.ownerQuestion,
      workspace: contextWithoutDigest.workspace,
      companyBrain: contextWithoutDigest.companyBrain,
      workingPreferences: contextWithoutDigest.workingPreferences,
      conversation: contextWithoutDigest.conversation,
      metaEvidence: contextWithoutDigest.metaEvidence,
      metaPayload: contextWithoutDigest.metaPayload,
      metaEvidenceProjection: contextWithoutDigest.metaEvidenceProjection,
      pendingApprovals,
      sources: sourceReferences.map(({ sourceType, sourceReference, provenance, sourceDigestSha256 }) => ({
        sourceType,
        sourceReference,
        provenance,
        sourceDigestSha256,
      })),
    };
    const context = OwnerStrategyContextV1Schema.parse({
      ...contextWithoutDigest,
      contextDigestSha256: advisoryDigest(digestMaterial),
    });
    assertNoSecrets(context, "Owner Strategy Context");

    const session = OwnerStrategySessionV1Schema.parse({
      schemaVersion: "1.0.0",
      sessionId,
      requestId: input.requestId,
      conversationId: input.conversationId,
      requestMessageId: input.requestMessageId,
      ownerQuestion: input.ownerQuestion,
      workingLanguage,
      businessCurrency: configSnapshot.content.business.currency,
      status: "QUEUED",
      companyBrainVersionId: brain.id,
      companyBrainVersionNumber: brain.versionNumber,
      metaSnapshotId: meta.snapshot?.snapshotId ?? null,
      finalContributionId: null,
      finalResponseMessageId: null,
      conversionId: null,
      contextDigestSha256: context.contextDigestSha256,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      metadata: {
        phase: "CONTEXT_READY",
        requestedMetaRange: meta.requestedRange,
        actualMetaRange: meta.snapshot?.dateRange ?? null,
        metaRangeMatch: meta.rangeMatch,
        leadCplSafety: meta.leadCplSafety,
        phase2Context: context,
      },
    });
    const run = OwnerStrategyRunV1Schema.parse({
      schemaVersion: "1.0.0",
      runId,
      sessionId,
      attempt: 1,
      trigger: "INITIAL",
      retryOfRunId: null,
      retryAuthorizedBy: null,
      retryAuthorizedAt: null,
      possiblePriorCostAcknowledged: false,
      status: "QUEUED",
      leaseOwner: null,
      leaseExpiresAt: null,
      contextDigestSha256: context.contextDigestSha256,
      startedAt: null,
      finishedAt: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    });
    const sources = sourceReferences.map((source) =>
      OwnerStrategyContextSourceV1Schema.parse({
        schemaVersion: "1.0.0",
        sourceId: this.generateId(),
        runId,
        ...source,
      }),
    );
    const prepared = { session, run, context, sources };
    const inserted = await repository.insertPrepared(prepared);
    if (!inserted) {
      const duplicate = await repository.findPreparedByRequestId(input.requestId);
      if (!duplicate) throw new OwnerStrategyContextError("IDEMPOTENCY_CONFLICT");
      return { ...duplicate, duplicate: true };
    }
    return { ...prepared, duplicate: false };
  }

  async #request(input: z.output<typeof PrepareOwnerStrategyContextInputSchema>) {
    const result = await this.database.query<{
      conversationType: string;
      conversationId: string;
      content: string;
      createdAt: string;
    }>(
      `SELECT c.conversation_type AS "conversationType", m.conversation_id AS "conversationId",
        m.content, m.created_at::text AS "createdAt"
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
       WHERE m.id=$1`,
      [input.requestMessageId],
    );
    const row = result.rows[0];
    if (
      !row ||
      row.conversationType !== "AI_TEAM" ||
      row.conversationId !== input.conversationId ||
      row.content !== input.ownerQuestion
    ) {
      throw new OwnerStrategyContextError("OWNER_REQUEST_MISMATCH");
    }
    return { ...row, createdAt: new Date(row.createdAt).toISOString() };
  }

  async #activeCompanyBrain() {
    const active = await resolveAuthoritativeActiveCompanyBrain(this.database);
    if (!active) throw new OwnerStrategyContextError("ACTIVE_COMPANY_BRAIN_MISSING");
    return CompanyBrainVersionV1Schema.parse({
      schemaVersion: active.schemaVersion,
      id: active.versionId,
      companyBrainId: active.companyId,
      versionNumber: active.versionNumber,
      status: "ACTIVE",
      content: active.content,
      checksumSha256: active.checksumSha256,
      createdAt: new Date(active.createdAt).toISOString(),
      activatedAt: new Date(active.activatedAt).toISOString(),
      archivedAt: null,
    });
  }

  async #conversationMessages(
    conversationId: string,
    requestMessageId: string,
    ownerQuestion: string,
  ): Promise<OwnerStrategyContextV1["conversation"]["messages"]> {
    const result = await this.database.query<MessageRow>(
      `SELECT id AS "messageId", sender_type AS "senderType", sender_id AS "senderId",
        content, created_at::text AS "createdAt"
       FROM messages
       WHERE conversation_id=$1
         AND id<>$2
         AND created_at < (SELECT created_at FROM messages WHERE id=$2)
       ORDER BY created_at DESC, id DESC LIMIT 60`,
      [conversationId, requestMessageId],
    );
    const candidates = result.rows
      .map((row, recency) => ({
        ...row,
        createdAt: new Date(row.createdAt).toISOString(),
        score: relevanceScore(row.content, ownerQuestion),
        recency,
      }))
      .filter((row) => safeConversationContent(row.content))
      .sort((left, right) => right.score - left.score || left.recency - right.recency);
    const selected: typeof candidates = [];
    let characterCount = 0;
    // Short answers often share no keywords with the original marketing goal.
    // Keep the latest safe question/answer turns before filling the relevance budget.
    const recent = [...candidates].sort((a,b)=>a.recency-b.recency).slice(0,4);
    const recentIds = new Set(recent.map(row=>row.messageId));
    for (const candidate of [...recent,...candidates.filter(row=>!recentIds.has(row.messageId))]) {
      if (selected.length >= 12) break;
      if (characterCount + candidate.content.length > 20_000) continue;
      selected.push(candidate);
      characterCount += candidate.content.length;
    }
    return selected
      .sort(
        (left, right) =>
          new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime() ||
          left.messageId.localeCompare(right.messageId),
      )
      .map(({ messageId, senderType, senderId, content, createdAt }) => ({
        messageId,
        senderType,
        senderId,
        content,
        createdAt,
        digestSha256: advisoryDigest({ messageId, senderType, senderId, content, createdAt }),
      }));
  }

  async #metaContext(question: string, configuredTimezone: string, now: string) {
    const repository = new MetaRepository(this.database);
    const workspaceId = await repository.deploymentWorkspaceId();
    const connection = await repository.connection(workspaceId);
    const relevant = isMetaRelevantAdvisory(question);
    const snapshots = connection ? await repository.snapshots(workspaceId, connection.connectionId, "REAL") : [];
    const timezone = snapshots[0]?.accountTimezone || configuredTimezone || "UTC";
    const preset = requestedMetaPreset(question);
    const requestedRange = preset ? dateRangeForPreset(preset, timezone, new Date(now)) : null;
    const exact = requestedRange
      ? snapshots.find(
          (snapshot) =>
            snapshot.dateRange.since === requestedRange.since &&
            snapshot.dateRange.until === requestedRange.until,
        )
      : null;
    const snapshot = relevant ? exact ?? snapshots[0] ?? null : null;
    if (!snapshot) {
      return {
        workspaceId,
        snapshot: null,
        requestedRange,
        rangeMatch: relevant ? "UNAVAILABLE" : "NOT_RELEVANT",
        evidence: {
          used: false as const,
          snapshotId: null,
          dateRange: null,
          freshness: "UNAVAILABLE" as const,
          evidenceKind: "UNAVAILABLE" as const,
        },
        payload: null,
        projection: null,
        leadCplSafety: {
          leadsAvailable: false,
          cplAvailable: false,
          rule: "No eligible saved REAL Meta snapshot was selected.",
          genericResultsRenamedAsLeads: false as const,
        },
      };
    }
    const validated = MetaPerformanceSnapshotV1Schema.parse(snapshot);
    const leadCplSafety = metaLeadSafety(validated);
    const boundedEntities = validated.entities.slice(0, 200).map((entity) => ({
      ...entity,
      metrics: {
        ...entity.metrics,
        leads: leadCplSafety.leadsAvailable
          ? entity.metrics.leads
          : { value: null, provenance: "UNAVAILABLE", source: null },
        cpl: leadCplSafety.cplAvailable
          ? entity.metrics.cpl
          : { value: null, provenance: "UNAVAILABLE", source: null },
      },
    }));
    const payload = JSON.parse(
      JSON.stringify({
        snapshotId: validated.snapshotId,
        requestedRange,
        actualRange: validated.dateRange,
        rangeMatch: exact ? "EXACT" : requestedRange ? "FALLBACK_NEWEST_REAL" : "NEWEST_REAL",
        capturedAt: validated.capturedAt,
        evidenceKind: validated.evidenceKind,
        accountName: validated.accountName ?? null,
        accountTimezone: validated.accountTimezone ?? null,
        entityCount: validated.entities.length,
        entitiesTruncated: validated.entities.length > boundedEntities.length,
        entities: boundedEntities,
        leadCplSafety,
      }),
    ) as Record<string, unknown>;
    const evidenceFreshness = freshness(validated.capturedAt, now);
    const projection = buildMetaAdvisoryEvidenceProjection({
      snapshot: validated,
      sourceDigestSha256: advisoryDigest(validated),
      freshness: evidenceFreshness,
      leadCplSafety,
    });
    return {
      workspaceId,
      snapshot: validated,
      requestedRange,
      rangeMatch: exact ? "EXACT" : requestedRange ? "FALLBACK_NEWEST_REAL" : "NEWEST_REAL",
      evidence: {
        used: true as const,
        snapshotId: validated.snapshotId,
        dateRange: validated.dateRange,
        freshness: evidenceFreshness,
        evidenceKind: "REAL" as const,
      },
      payload,
      projection,
      leadCplSafety,
    };
  }

  async #pendingApprovals() {
    const result = await this.database.query<{
      approvalId: string;
      campaignId: string;
      outputType: string;
    }>(
      `SELECT a.id AS "approvalId", a.campaign_id AS "campaignId",
        COALESCE(o.output_type, lower(a.subject_type)) AS "outputType"
       FROM approvals a LEFT JOIN agent_outputs o
        ON a.subject_type='AGENT_OUTPUT' AND o.id=a.subject_id
       JOIN campaigns c ON c.id=a.campaign_id
       WHERE a.status='PENDING' AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true'
       ORDER BY a.requested_at DESC, a.id LIMIT 50`,
    );
    return result.rows;
  }

  #source(
    sourceType: OwnerStrategyContextV1["sourceReferences"][number]["sourceType"],
    sourceReference: string,
    provenance: string,
    digestValue: unknown,
    capturedAt: string,
  ): OwnerStrategyContextV1["sourceReferences"][number] {
    return {
      sourceType,
      sourceReference,
      provenance,
      sourceDigestSha256: advisoryDigest(digestValue),
      capturedAt,
      metadata: {},
    };
  }
}
