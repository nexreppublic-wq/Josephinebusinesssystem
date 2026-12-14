import type { ApplicationDatabase } from "../../database/database.js";
import { canonicalJson } from "./write-execution/contracts.js";
import { U4bMvpError, type U4bApprovalAnchorStore, type U4bDraftApprovalAnchor, type U4bDraftSet,
  type U4bExecutionAnchor, type U4bExecutionAnchorStore } from "./u4b-mvp.js";

const SHA = /^[a-f0-9]{64}$/;
const KEY = "u4bDraftApprovals";
const EXECUTION_KEY = "u4bExecutionReceipts";
const META_ID = /^\d{1,40}$/;

function parseExecutionAnchor(key: string, value: unknown, set: U4bDraftSet): U4bExecutionAnchor {
  const anchor = value as Record<string, unknown> | null;
  const parents = anchor?.parentObjectIds as Record<string, unknown> | null | undefined;
  const parentOk = (item: unknown) => item === null || (typeof item === "string" && META_ID.test(item));
  if (!anchor || typeof anchor !== "object" || Array.isArray(anchor) || Object.keys(anchor).length !== 11
    || anchor.version !== 1 || anchor.draftSetId !== set.draftSetId
    || !["zh", "en"].includes(String(anchor.language)) || !["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"].includes(String(anchor.action))
    || key !== `${String(anchor.language)}:${String(anchor.action)}`
    || !/^[a-f0-9]{64}:(?:CAMPAIGN_CREATE|ADSET_CREATE|AD_CREATE)$/.test(String(anchor.idempotencyKey))
    || !String(anchor.idempotencyKey).endsWith(`:${String(anchor.action)}`)
    || !/^[a-f0-9-]{36}$/.test(String(anchor.proposalId)) || !SHA.test(String(anchor.requestSha256))
    || !META_ID.test(String(anchor.metaObjectId)) || typeof anchor.metaObjectId !== "string"
    || !parents || typeof parents !== "object" || Array.isArray(parents) || Object.keys(parents).length !== 2
    || !parentOk(parents.campaignId) || !parentOk(parents.adSetId)
    || !SHA.test(String(anchor.approvalAnchorSha256))
    || typeof anchor.verifiedAt !== "string" || !Number.isFinite(Date.parse(anchor.verifiedAt))) {
    throw new U4bMvpError("U4B_EXECUTION_ANCHOR_INVALID");
  }
  return anchor as unknown as U4bExecutionAnchor;
}

/**
 * The database record of every verified U4b write (actual Meta object ID + language + action + approval
 * anchor), written insert-only into the same Owner-approved Ads plan approval record
 * (`approvals.evidence.u4bExecutionReceipts.<draftSetId>.<language>:<action>`) — no schema or migration change.
 * It can only be written once the draft approval anchor exists. The parent chain is resolved from here only.
 */
export function u4bDatabaseExecutionAnchorStore(database: ApplicationDatabase): U4bExecutionAnchorStore {
  const read = async (set: U4bDraftSet): Promise<Record<string, U4bExecutionAnchor>> => {
    const rows = await database.query<{ anchors: unknown }>(
      `SELECT evidence->'${EXECUTION_KEY}'->$2::text AS anchors FROM approvals
       WHERE id::text=$1 AND subject_type='AGENT_OUTPUT' AND status='APPROVED'`,
      [set.adsPlanApprovalId, set.draftSetId],
    );
    if (rows.rows.length !== 1) throw new U4bMvpError("U4B_APPROVED_PACKAGE_NOT_FOUND");
    const value = rows.rows[0]!.anchors;
    if (value === null || value === undefined) return {};
    if (typeof value !== "object" || Array.isArray(value)) throw new U4bMvpError("U4B_EXECUTION_ANCHOR_INVALID");
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([key, entry]) => [key, parseExecutionAnchor(key, entry, set)]));
  };
  return {
    read,
    async record(set, anchor) {
      const key = `${anchor.language}:${anchor.action}`;
      parseExecutionAnchor(key, anchor, set);
      const updated = await database.query<{ id: string }>(
        `UPDATE approvals
           SET evidence = jsonb_set(
             evidence || jsonb_build_object('${EXECUTION_KEY}', COALESCE(evidence->'${EXECUTION_KEY}', '{}'::jsonb)),
             ARRAY['${EXECUTION_KEY}', $2::text],
             COALESCE(evidence->'${EXECUTION_KEY}'->$2::text, '{}'::jsonb) || jsonb_build_object($3::text, $4::jsonb),
             true)
         WHERE id::text=$1 AND subject_type='AGENT_OUTPUT' AND status='APPROVED'
           AND COALESCE(evidence->'${KEY}', '{}'::jsonb) ? $2::text
           AND NOT (COALESCE(evidence->'${EXECUTION_KEY}'->$2::text, '{}'::jsonb) ? $3::text)
         RETURNING id::text AS id`,
        [set.adsPlanApprovalId, set.draftSetId, key, JSON.stringify(anchor)],
      );
      if (updated.rows.length === 1) return;
      // Insert-only: an existing execution anchor is never replaced; it may only be re-confirmed byte-for-byte.
      const existing = (await read(set))[key];
      if (!existing) throw new U4bMvpError("U4B_EXECUTION_ANCHOR_WRITE_REJECTED");
      if (canonicalJson(existing) !== canonicalJson(anchor)) throw new U4bMvpError("U4B_EXECUTION_ANCHOR_CONFLICT");
    },
  };
}

function parseAnchor(value: unknown, set: U4bDraftSet): U4bDraftApprovalAnchor {
  const anchor = value as Record<string, unknown> | null;
  if (!anchor || typeof anchor !== "object" || Array.isArray(anchor) || Object.keys(anchor).length !== 6
    || anchor.version !== 1 || anchor.draftSetId !== set.draftSetId
    || !SHA.test(String(anchor.draftSetSha256)) || !SHA.test(String(anchor.requestAuthorizationsSha256))
    || typeof anchor.approvedBy !== "string" || !anchor.approvedBy || typeof anchor.approvedAt !== "string"
    || !Number.isFinite(Date.parse(anchor.approvedAt))) {
    throw new U4bMvpError("U4B_DRAFT_APPROVAL_ANCHOR_INVALID");
  }
  return anchor as unknown as U4bDraftApprovalAnchor;
}

/**
 * The database trust root of a U4b draft approval. The digest of the full draft set and of its six
 * authoritative request authorizations is written, insert-only, into the existing Owner-approved Ads plan
 * approval record (`approvals.evidence.u4bDraftApprovals.<draftSetId>`) — no schema or migration change.
 * Files in the private control root are never the trust root: every admission compares against this record.
 */
export function u4bDatabaseApprovalAnchorStore(database: ApplicationDatabase): U4bApprovalAnchorStore {
  const read = async (set: U4bDraftSet): Promise<U4bDraftApprovalAnchor | null> => {
    const rows = await database.query<{ anchor: unknown }>(
      `SELECT evidence->'${KEY}'->$2::text AS anchor FROM approvals
       WHERE id::text=$1 AND subject_type='AGENT_OUTPUT' AND status='APPROVED'`,
      [set.adsPlanApprovalId, set.draftSetId],
    );
    if (rows.rows.length !== 1) throw new U4bMvpError("U4B_APPROVED_PACKAGE_NOT_FOUND");
    const value = rows.rows[0]!.anchor;
    return value === null || value === undefined ? null : parseAnchor(value, set);
  };
  return {
    read,
    async record(set, anchor) {
      parseAnchor(anchor, set);
      const updated = await database.query<{ id: string }>(
        `UPDATE approvals
           SET evidence = evidence || jsonb_build_object('${KEY}',
             COALESCE(evidence->'${KEY}', '{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb))
         WHERE id::text=$1 AND subject_type='AGENT_OUTPUT' AND status='APPROVED'
           AND NOT (COALESCE(evidence->'${KEY}', '{}'::jsonb) ? $2::text)
         RETURNING id::text AS id`,
        [set.adsPlanApprovalId, set.draftSetId, JSON.stringify(anchor)],
      );
      if (updated.rows.length === 1) return;
      // Insert-only: an existing anchor is never replaced; it may only be re-confirmed byte-for-byte.
      const existing = await read(set);
      if (!existing) throw new U4bMvpError("U4B_APPROVED_PACKAGE_NOT_FOUND");
      if (canonicalJson(existing) !== canonicalJson(anchor)) throw new U4bMvpError("U4B_DRAFT_APPROVAL_ANCHOR_MISMATCH");
    },
  };
}
