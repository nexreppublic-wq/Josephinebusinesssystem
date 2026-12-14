import { randomUUID } from "node:crypto";

import type { SqlExecutor } from "../../database/database.js";
import { SqlActivityEventService } from "../../core/orchestrator/services/sql-activity-event.service.js";
import { ActivityEventV1Schema } from "../../schemas/activity/v1/activity-event.schema.js";
import {
  GroundingEvidenceSchema,
  type GroundingEvidence,
} from "../sales-consultant/production-channel-port.js";

export type GroundingEvidenceAggregate = "reply_decision" | "outbound_intent" | "conversation";
export type GroundingEvidenceEvent =
  | "WHATSAPP_REPLY_GROUNDING_EVIDENCE"
  | "WHATSAPP_OUTBOUND_GROUNDING_EVIDENCE"
  | "WHATSAPP_HANDOFF_GROUNDING_EVIDENCE";

export function normalizedGroundingEvidence(value: GroundingEvidence | undefined): GroundingEvidence {
  const evidence = GroundingEvidenceSchema.parse(value ?? {
    sourceRefs: [],
    verification: {},
    priceGate: {
      directPriceQuestion: false,
      requiredSourceRefsPresent: false,
      verificationConfirmed: false,
      exactAmountAndCurrencyMatch: false,
      decision: "NOT_APPLICABLE",
    },
  });
  const sourceRefs = [...new Set(evidence.sourceRefs)].sort();
  const verification = Object.fromEntries(sourceRefs.flatMap((sourceRef) =>
    evidence.verification[sourceRef] === "HUMAN_ANSWER" ? [[sourceRef, "HUMAN_ANSWER" as const]] : []));
  return GroundingEvidenceSchema.parse({ ...evidence, sourceRefs, verification });
}

export async function persistGroundingEvidence(
  sql: SqlExecutor,
  input: {
    aggregateType: GroundingEvidenceAggregate;
    aggregateId: string;
    eventType: GroundingEvidenceEvent;
    evidence: GroundingEvidence | undefined;
    relatedId?: string | null;
    ownershipRevision?: number | null;
    outcome?: string | null;
    occurredAt: string;
  },
): Promise<void> {
  const evidence = normalizedGroundingEvidence(input.evidence);
  await new SqlActivityEventService(sql).record(ActivityEventV1Schema.parse({
    schemaVersion: "1.0.0",
    id: randomUUID(),
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    eventType: input.eventType,
    actor: { type: "SYSTEM", id: "owner-whatsapp-grounding-p20" },
    payload: {
      schemaVersion: "P20",
      sourceRefs: evidence.sourceRefs,
      verification: evidence.verification,
      priceGate: evidence.priceGate,
      relatedId: input.relatedId ?? null,
      ownershipRevision: input.ownershipRevision ?? null,
      outcome: input.outcome ?? null,
    },
    occurredAt: input.occurredAt,
  }));
}

export async function readGroundingEvidence(
  sql: SqlExecutor,
  aggregateType: GroundingEvidenceAggregate,
  aggregateId: string,
  eventType: GroundingEvidenceEvent,
): Promise<GroundingEvidence | null> {
  const row = (await sql.query<{ payload: unknown }>(
    `SELECT payload FROM activity_events
     WHERE aggregate_type=$1 AND aggregate_id=$2 AND event_type=$3
     ORDER BY occurred_at DESC,id DESC LIMIT 1`,
    [aggregateType, aggregateId, eventType],
  )).rows[0];
  if (!row?.payload || typeof row.payload !== "object" || Array.isArray(row.payload)) return null;
  const payload = row.payload as Record<string, unknown>;
  const parsed = GroundingEvidenceSchema.safeParse({
    sourceRefs: payload.sourceRefs,
    verification: payload.verification,
    priceGate: payload.priceGate,
  });
  return parsed.success ? normalizedGroundingEvidence(parsed.data) : null;
}
