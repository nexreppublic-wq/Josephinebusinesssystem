import type { z } from "zod";

import { ActivityEventV1Schema } from "./activity/v1/activity-event.schema.js";
import { AgentOutputV1Schema } from "./agent/v1/agent-output.schema.js";
import { AgentRegistryV1Schema } from "./agent/v1/agent-registry.schema.js";
import { AgentRunV1Schema } from "./agent/v1/agent-run.schema.js";
import { AgentRunContextTraceV1Schema } from "./agent/v1/agent-run-context-trace.schema.js";
import { ApprovalV1Schema } from "./approval/v1/approval.schema.js";
import { AssetReferenceV1Schema } from "./asset/v1/asset-reference.schema.js";
import { CampaignStageV1Schema } from "./campaign/v1/campaign-stage.schema.js";
import { CampaignV1Schema } from "./campaign/v1/campaign.schema.js";
import { CompanyBrainV1Schema } from "./company-brain/v1/company-brain.schema.js";
import { CompanyBrainVersionV1Schema } from "./company-brain/v1/company-brain-version.schema.js";
import { PortableCompanyBrainPackageV1Schema } from "./company-brain/portable/v1/portable-company-brain-package.schema.js";
import { ConversationV1Schema } from "./conversation/v1/conversation.schema.js";
import { MessageV1Schema } from "./conversation/v1/message.schema.js";
import { HandoffV1Schema } from "./handoff/v1/handoff.schema.js";
import { TaskV1Schema } from "./task/v1/task.schema.js";
import { RoutingDecisionV1Schema } from "./orchestrator/v1/routing-decision.schema.js";
import { OwnerStrategyAnswerV1Schema } from "./advisory/v1/owner-strategy-answer.schema.js";
import { OwnerStrategyContextV1Schema } from "./advisory/v1/owner-strategy-context.schema.js";
import {
  OwnerStrategyContextSourceV1Schema,
  OwnerStrategyContributionRecordV1Schema,
  OwnerStrategyConversionV1Schema,
  OwnerStrategyRunV1Schema,
  OwnerStrategySessionV1Schema,
} from "./advisory/v1/owner-strategy-session.schema.js";
import { StrategyContributionV1Schema } from "./advisory/v1/strategy-contribution.schema.js";
import { MetaAdvisoryEvidenceProjectionV1Schema } from "./advisory/v1/meta-advisory-evidence-projection.schema.js";
import { OwnerStrategyChatViewV1Schema } from "./advisory/v1/owner-strategy-chat.schema.js";

export const contractSchemas = {
  "company-brain@1.0.0": CompanyBrainV1Schema,
  "company-brain-version@1.0.0": CompanyBrainVersionV1Schema,
  "portable-company-brain-package@1.0.0": PortableCompanyBrainPackageV1Schema,
  "agent-registry@1.0.0": AgentRegistryV1Schema,
  "campaign@1.0.0": CampaignV1Schema,
  "campaign-stage@1.0.0": CampaignStageV1Schema,
  "task@1.0.0": TaskV1Schema,
  "agent-output@1.0.0": AgentOutputV1Schema,
  "approval@1.0.0": ApprovalV1Schema,
  "handoff@1.0.0": HandoffV1Schema,
  "conversation@1.0.0": ConversationV1Schema,
  "message@1.0.0": MessageV1Schema,
  "asset-reference@1.0.0": AssetReferenceV1Schema,
  "activity-event@1.0.0": ActivityEventV1Schema,
  "agent-run@1.0.0": AgentRunV1Schema,
  "agent-run-context-trace@1.0.0": AgentRunContextTraceV1Schema,
  "routing-decision@1.0.0": RoutingDecisionV1Schema,
  "owner-strategy-session@1.0.0": OwnerStrategySessionV1Schema,
  "owner-strategy-run@1.0.0": OwnerStrategyRunV1Schema,
  "owner-strategy-context-source@1.0.0": OwnerStrategyContextSourceV1Schema,
  "owner-strategy-contribution-record@1.0.0": OwnerStrategyContributionRecordV1Schema,
  "owner-strategy-conversion@1.0.0": OwnerStrategyConversionV1Schema,
  "owner-strategy-context@1.0.0": OwnerStrategyContextV1Schema,
  "meta-advisory-evidence-projection@1.0.0": MetaAdvisoryEvidenceProjectionV1Schema,
  "strategy-contribution@1.0.0": StrategyContributionV1Schema,
  "owner-strategy-answer@1.0.0": OwnerStrategyAnswerV1Schema,
  "owner-strategy-chat-view@1.0.0": OwnerStrategyChatViewV1Schema,
} as const satisfies Record<string, z.ZodType>;

export type ContractName = keyof typeof contractSchemas;
export type ContractOutput<Name extends ContractName> = z.output<
  (typeof contractSchemas)[Name]
>;
