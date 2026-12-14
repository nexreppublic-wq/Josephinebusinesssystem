import { z } from "zod";

import {
  ActorV1Schema,
  JsonObjectSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const ApprovalSubjectTypeSchema = z.enum([
  "ASSET",
  "CAMPAIGN",
  "CAMPAIGN_STAGE",
  "TASK",
  "AGENT_OUTPUT",
  "HANDOFF",
]);

export const ApprovalStatusSchema = z.enum([
  "PENDING",
  "APPROVED",
  "REJECTED",
  "REQUEST_REVISION",
  "CANCELLED",
]);

export const ApprovalSubjectV1Schema = z
  .object({
    type: ApprovalSubjectTypeSchema,
    id: UuidSchema,
  })
  .strict();

export const ApprovalV1Schema = z
  .object({
    ...VersionedEntityFields,
    campaignId: UuidSchema.nullable(),
    subject: ApprovalSubjectV1Schema,
    status: ApprovalStatusSchema,
    requestedBy: ActorV1Schema,
    requestedAt: TimestampSchema,
    decidedBy: ActorV1Schema.nullable().default(null),
    decidedAt: TimestampSchema.nullable().default(null),
    decisionNote: z.string().max(10_000).nullable().default(null),
    evidence: JsonObjectSchema.default({}),
  })
  .strict()
  .check((context) => {
    const approval = context.value;
    if(approval.campaignId===null&&approval.subject.type!=='ASSET')context.issues.push({code:'custom',input:approval,message:'Only Asset Rights Review may omit Campaign.',path:['campaignId']});
    const isPending = approval.status === "PENDING";
    if(approval.status==='REQUEST_REVISION'&&!approval.decisionNote?.trim())context.issues.push({code:'custom',input:approval,message:'Human revision instructions required.',path:['decisionNote']});
    if (isPending && (approval.decidedBy !== null || approval.decidedAt !== null)) {
      context.issues.push({
        code: "custom",
        input: approval,
        message: "A pending approval cannot contain decision fields.",
        path: ["status"],
      });
    }
    if (!isPending && approval.status !== "CANCELLED") {
      if (approval.decidedBy === null || approval.decidedAt === null) {
        context.issues.push({
          code: "custom",
          input: approval,
          message: "A decided approval requires decidedBy and decidedAt.",
          path: ["decidedAt"],
        });
      }
    }
  });

export type ApprovalSubjectType = z.infer<typeof ApprovalSubjectTypeSchema>;
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;
export type ApprovalSubjectV1 = z.infer<typeof ApprovalSubjectV1Schema>;
export type ApprovalV1 = z.infer<typeof ApprovalV1Schema>;
