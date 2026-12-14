import { AdsSetupPackagePayloadV1Schema } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { CreativePackagePayloadV1Schema } from "../../agents/brand-ambassador/output-schema/v1/creative-package.schema.js";
import { CampaignBriefPayloadV1Schema } from "../../agents/marketing-manager/output-schema/v1/campaign-brief.schema.js";

export type AgentAction =
  | "strategy"
  | "campaign-brief"
  | "marketing-goals"
  | "offer-promotion-planning"
  | "kpi"
  | "marketing-direction"
  | "specialist-task-brief"
  | "hooks"
  | "copy"
  | "scripts"
  | "storyboard"
  | "visual-direction"
  | "creative-package"
  | "ads-setup"
  | "audience-targeting"
  | "budget-recommendation"
  | "placement"
  | "bidding-logic"
  | "optimization-logic"
  | "final-creative-production"
  | "campaign-strategy-ownership"
  | "ads-budget-targeting-decision"
  | "meta-ads-launch"
  | "sales-follow-up";

interface RolePolicy {
  allowedActions: ReadonlySet<AgentAction>;
  forbiddenActions: ReadonlySet<AgentAction>;
  outputType: string;
}

const rolePolicies: Readonly<Record<string, RolePolicy>> = {
  "marketing-manager": {
    allowedActions: new Set([
      "strategy",
      "campaign-brief",
      "marketing-goals",
      "offer-promotion-planning",
      "kpi",
      "marketing-direction",
      "specialist-task-brief",
    ]),
    forbiddenActions: new Set([
      "final-creative-production",
      "meta-ads-launch",
      "sales-follow-up",
    ]),
    outputType: "campaign-brief",
  },
  "brand-ambassador": {
    allowedActions: new Set([
      "hooks",
      "copy",
      "scripts",
      "storyboard",
      "visual-direction",
      "creative-package",
    ]),
    forbiddenActions: new Set([
      "campaign-strategy-ownership",
      "ads-budget-targeting-decision",
      "meta-ads-launch",
      "sales-follow-up",
    ]),
    outputType: "creative-package",
  },
  "ads-specialist": {
    allowedActions: new Set([
      "ads-setup",
      "audience-targeting",
      "budget-recommendation",
      "placement",
      "bidding-logic",
      "optimization-logic",
    ]),
    forbiddenActions: new Set([
      "campaign-strategy-ownership",
      "final-creative-production",
      "meta-ads-launch",
      "sales-follow-up",
    ]),
    outputType: "ads-setup-package",
  },
};

export class RoleBoundaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RoleBoundaryError";
  }
}

export function assertAgentActionAllowed(agentId: string, action: AgentAction): void {
  const policy = rolePolicies[agentId];
  if (!policy) {
    throw new RoleBoundaryError(`Agent ${agentId} has no executable role policy.`);
  }
  if (policy.forbiddenActions.has(action) || !policy.allowedActions.has(action)) {
    throw new RoleBoundaryError(`Agent ${agentId} is not allowed to perform ${action}.`);
  }
}

export function assertAgentOutputType(agentId: string, outputType: string): void {
  const policy = rolePolicies[agentId];
  if (!policy || policy.outputType !== outputType) {
    throw new RoleBoundaryError(
      `Agent ${agentId} cannot produce output type ${outputType}.`,
    );
  }
}

export function validateAgentOutputPayload(agentId: string, payload: unknown): unknown {
  switch (agentId) {
    case "marketing-manager":
      return CampaignBriefPayloadV1Schema.parse(payload);
    case "brand-ambassador":
      return CreativePackagePayloadV1Schema.parse(payload);
    case "ads-specialist":
      return AdsSetupPackagePayloadV1Schema.parse(payload);
    default:
      throw new RoleBoundaryError(`Agent ${agentId} has no executable output contract.`);
  }
}
