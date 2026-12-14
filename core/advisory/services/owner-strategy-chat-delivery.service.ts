import { randomUUID } from "node:crypto";

import type { ApplicationDatabase } from "../../../database/database.js";
import { OwnerStrategyChatViewV1Schema, type OwnerStrategyChatViewV1 } from "../../../schemas/advisory/v1/owner-strategy-chat.schema.js";
import { MarketingSynthesisContributionV1Schema } from "../../../schemas/advisory/v1/strategy-contribution.schema.js";
import {
  ADVISORY_SESSION_VIEW_CONTRIBUTIONS_SQL,
  ADVISORY_SESSION_VIEW_RUN_SQL,
  ADVISORY_SESSION_VIEW_SESSION_SQL,
} from "../../student-update/cloud-read-only-query.js";

type JsonMap = Record<string, unknown>;

function object(value: unknown): JsonMap {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonMap : {};
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function contributionState(value: string | undefined): OwnerStrategyChatViewV1["progress"][number]["state"] {
  if (value === "RUNNING" || value === "SUCCEEDED" || value === "FAILED" || value === "UNKNOWN_PROVIDER_OUTCOME") return value;
  return "PENDING";
}

export class OwnerStrategyChatDeliveryService {
  constructor(
    readonly database: ApplicationDatabase,
    readonly now: () => string = () => new Date().toISOString(),
    readonly generateId: () => string = randomUUID,
  ) {}

  async deliverNextReady(): Promise<{ sessionId: string; runId: string } | null> {
    const result = await this.database.query<{ sessionId: string; runId: string }>(`SELECT
        s.session_id AS "sessionId",r.run_id AS "runId"
      FROM owner_strategy_sessions s
      JOIN owner_strategy_runs r ON r.session_id=s.session_id AND r.status='SUCCEEDED'
      WHERE s.status='RUNNING' AND s.final_contribution_id IS NOT NULL
        AND s.final_response_message_id IS NULL
      ORDER BY r.finished_at,s.updated_at LIMIT 1`);
    const row = result.rows[0];
    if (!row) return null;
    await this.deliverSucceededRun(row.sessionId, row.runId);
    return row;
  }

  async deliverSucceededRun(sessionId: string, runId: string): Promise<string> {
    return this.database.transaction(async (transaction) => {
      const result = await transaction.query<{
        conversationId: string;
        finalResponseMessageId: string | null;
        finalContributionId: string | null;
        output: unknown;
        contributionStatus: string;
        runStatus: string;
      }>(`SELECT s.conversation_id AS "conversationId",s.final_response_message_id AS "finalResponseMessageId",
          s.final_contribution_id AS "finalContributionId",c.output,c.status AS "contributionStatus",r.status AS "runStatus"
        FROM owner_strategy_sessions s
        JOIN owner_strategy_runs r ON r.session_id=s.session_id AND r.run_id=$2
        LEFT JOIN owner_strategy_contributions c ON c.contribution_id=s.final_contribution_id AND c.run_id=r.run_id
        WHERE s.session_id=$1 FOR UPDATE OF s`, [sessionId, runId]);
      const row = result.rows[0];
      if (!row) throw new Error("Owner Strategy delivery session was not found.");
      if (row.finalResponseMessageId) return row.finalResponseMessageId;
      if (row.runStatus !== "SUCCEEDED" || row.contributionStatus !== "SUCCEEDED" || !row.output) {
        throw new Error("Owner Strategy delivery requires persisted successful synthesis.");
      }
      const synthesis = MarketingSynthesisContributionV1Schema.parse(row.output);
      const messageId = this.generateId();
      const at = this.now();
      await transaction.query(`INSERT INTO messages (
          id,schema_version,conversation_id,sender_type,sender_id,content,metadata,created_at
        ) VALUES ($1,'1.0.0',$2,'AGENT','marketing-manager',$3,$4::jsonb,$5)`, [
        messageId,
        row.conversationId,
        synthesis.answer.executiveSummary,
        JSON.stringify({ messageKind: "OWNER_STRATEGY_FINAL", advisorySessionId: sessionId }),
        at,
      ]);
      const updated = await transaction.query(`UPDATE owner_strategy_sessions
        SET status='SUCCEEDED',final_response_message_id=$2,completed_at=$3,
          metadata=metadata || $4::jsonb,updated_at=$3
        WHERE session_id=$1 AND status='RUNNING' AND final_response_message_id IS NULL`, [
        sessionId,
        messageId,
        at,
        JSON.stringify({ phase: "DELIVERED_TO_CHAT" }),
      ]);
      if (updated.rowCount !== 1) throw new Error("Owner Strategy final Chat delivery was not persisted.");
      await transaction.query("UPDATE conversations SET updated_at=$2 WHERE id=$1", [row.conversationId, at]);
      return messageId;
    });
  }

  async view(sessionId: string): Promise<OwnerStrategyChatViewV1 | null> {
    const sessions = await this.database.query<Record<string, unknown>>(ADVISORY_SESSION_VIEW_SESSION_SQL, [sessionId]);
    const session = sessions.rows[0];
    if (!session) return null;
    const runs = await this.database.query<Record<string, unknown>>(ADVISORY_SESSION_VIEW_RUN_SQL, [sessionId]);
    const run = runs.rows[0];
    if (!run) throw new Error("Owner Strategy session is missing its run.");
    const contributions = await this.database.query<Record<string, unknown>>(ADVISORY_SESSION_VIEW_CONTRIBUTIONS_SQL, [run.runId]);
    const byType = new Map(contributions.rows.map((row) => [String(row.contributionType), row]));
    const meta = object(session.metadata);
    const phase2 = object(meta.phase2Context);
    const metaEvidence = object(phase2.metaEvidence);
    const dateRange = object(metaEvidence.dateRange);
    const leadCpl = object(meta.leadCplSafety);
    const requested = object(meta.requestedMetaRange);
    const actual = object(meta.actualMetaRange);
    const certification = String(meta.companyBrainCertificationSource ?? "");
    const reviewPending = certification.includes("HUMAN_REVIEW_PENDING") || meta.companyBrainReviewStatus === "HUMAN_REVIEW_PENDING";
    const freshness = ["FRESH", "STALE", "UNAVAILABLE"].includes(String(metaEvidence.freshness))
      ? String(metaEvidence.freshness) as "FRESH" | "STALE" | "UNAVAILABLE"
      : "UNAVAILABLE";
    const warnings: OwnerStrategyChatViewV1["warnings"] = [];
    if (reviewPending) warnings.push("COMPANY_BRAIN_REVIEW_PENDING");
    if (freshness === "STALE") warnings.push("META_STALE");
    if (metaEvidence.used === true && (requested.since !== actual.since || requested.until !== actual.until)) warnings.push("META_RANGE_INCOMPLETE");
    if (leadCpl.leadsAvailable === false) warnings.push("LEADS_UNAVAILABLE");
    if (leadCpl.cplAvailable === false) warnings.push("CPL_UNAVAILABLE");

    let answer: OwnerStrategyChatViewV1["answer"] = null;
    const synthesisRow = byType.get("MARKETING_SYNTHESIS");
    if (session.status === "SUCCEEDED" && synthesisRow?.status === "SUCCEEDED") {
      const synthesis = MarketingSynthesisContributionV1Schema.parse(synthesisRow.output);
      const value = synthesis.answer;
      answer = {
        title: value.title,
        executiveSummary: value.executiveSummary,
        businessContextUsed: value.businessContextUsed,
        recommendedStrategy: value.recommendedStrategy,
        priorityActions: value.priorityActions,
        contentStrategy: value.contentStrategy,
        adsStrategy: value.adsStrategy,
        measurementPlan: value.measurementPlan,
        assumptions: value.assumptions,
        unknowns: value.unknowns,
        risks: value.risks,
        ownerDecisionsRequired: value.ownerDecisionsRequired,
      };
    }
    const contributors = contributions.rows
      .filter((row) => row.status === "SUCCEEDED")
      .map((row) => String(row.agentId))
      .filter((agentId): agentId is "marketing-manager" | "brand-ambassador" | "ads-specialist" =>
        ["marketing-manager", "brand-ambassador", "ads-specialist"].includes(agentId));
    const terminalFailure = session.status === "FAILED" || session.status === "UNKNOWN_PROVIDER_OUTCOME";
    const runError = object(run.error);
    const possiblePriorCost = session.status === "UNKNOWN_PROVIDER_OUTCOME" || runError.possiblePriorProviderCost === true;
    const synthesisStarted=Boolean(synthesisRow);
    const optionalContributionState=(type:"ADS_EVIDENCE"|"BRAND_DIRECTION")=>{
      const row=byType.get(type);
      return row?contributionState(String(row.status)):(synthesisStarted||session.status==="SUCCEEDED"?"NOT_USED":"PENDING");
    };
    return OwnerStrategyChatViewV1Schema.parse({
      schemaVersion: "1.0.0",
      sessionId: session.sessionId,
      conversationId: session.conversationId,
      status: session.status,
      workingLanguage: session.workingLanguage,
      createdAt: iso(session.createdAt as Date | string),
      updatedAt: iso(session.updatedAt as Date | string),
      progress: [
        { key: "UNDERSTANDING", state: "SUCCEEDED" },
        { key: "COMPANY_CONTEXT", state: "SUCCEEDED" },
        { key: "META_CONTEXT", state: metaEvidence.used === true ? "SUCCEEDED" : "NOT_USED" },
        { key: "ADS_EVIDENCE", state: optionalContributionState("ADS_EVIDENCE") },
        { key: "BRAND_DIRECTION", state: optionalContributionState("BRAND_DIRECTION") },
        { key: "MARKETING_SYNTHESIS", state: contributionState(String(byType.get("MARKETING_SYNTHESIS")?.status ?? "")) },
        { key: "COMPLETE", state: session.status === "SUCCEEDED" ? "SUCCEEDED" : terminalFailure ? session.status : "PENDING" },
      ],
      contributors: [...new Set(contributors)],
      evidence: {
        companyBrain: {
          versionLabel: reviewPending ? String(meta.companyBrainDisplayVersion ?? "TEMP 0.1") : `V${String(session.companyBrainVersionNumber)}`,
          reviewStatus: reviewPending ? "HUMAN_REVIEW_PENDING" : "ACTIVE",
        },
        meta: {
          used: metaEvidence.used === true,
          since: typeof dateRange.since === "string" ? dateRange.since : null,
          until: typeof dateRange.until === "string" ? dateRange.until : null,
          freshness,
        },
      },
      warnings,
      answer,
      failure: terminalFailure ? { kind: session.status, possiblePriorCost } : null,
      retry: {
        allowed: terminalFailure,
        requiresExplicitConfirmation: true,
        possiblePriorCostAcknowledgementRequired: possiblePriorCost,
      },
    });
  }

  async listConversation(conversationId: string): Promise<OwnerStrategyChatViewV1[]> {
    const result = await this.database.query<{ sessionId: string }>(
      `SELECT session_id AS "sessionId" FROM owner_strategy_sessions WHERE conversation_id=$1 ORDER BY created_at`,
      [conversationId],
    );
    const views = await Promise.all(result.rows.map((row) => this.view(row.sessionId)));
    return views.filter((value): value is OwnerStrategyChatViewV1 => value !== null);
  }
}
