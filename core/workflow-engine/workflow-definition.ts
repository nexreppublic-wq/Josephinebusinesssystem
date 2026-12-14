export type WorkflowPhase = "MARKETING" | "BRAND" | "ADS";

export interface WorkflowPhaseDefinition {
  phase: WorkflowPhase;
  stageKey: string;
  stageName: string;
  agentId: string;
  taskTitle: string;
  primaryAction: "campaign-brief" | "creative-package" | "ads-setup";
  outputType: string;
  approvalSubject: string;
  nextPhase: WorkflowPhase | null;
  automaticNextTask: boolean;
}

export const WORKFLOW_PHASES: Readonly<Record<WorkflowPhase, WorkflowPhaseDefinition>> = {
  MARKETING: {
    phase: "MARKETING",
    stageKey: "campaign-brief",
    stageName: "Campaign Brief",
    agentId: "marketing-manager",
    taskTitle: "Create Campaign Brief",
    primaryAction: "campaign-brief",
    outputType: "campaign-brief",
    approvalSubject: "Campaign Brief",
    nextPhase: "BRAND",
    automaticNextTask: true,
  },
  BRAND: {
    phase: "BRAND",
    stageKey: "creative-package",
    stageName: "Creative Package",
    agentId: "brand-ambassador",
    taskTitle: "Create Creative Package",
    primaryAction: "creative-package",
    outputType: "creative-package",
    approvalSubject: "Creative Package",
    nextPhase: "ADS",
    automaticNextTask: true,
  },
  ADS: {
    phase: "ADS",
    stageKey: "ads-setup",
    stageName: "Ads Setup",
    agentId: "ads-specialist",
    taskTitle: "Create Ads Setup Package",
    primaryAction: "ads-setup",
    outputType: "ads-setup-package",
    approvalSubject: "Ads Launch",
    nextPhase: null,
    automaticNextTask: false,
  },
};

export const PHASE_ORDER: readonly WorkflowPhase[] = ["MARKETING", "BRAND", "ADS"];

export function phaseForAgent(agentId: string): WorkflowPhaseDefinition | null {
  return Object.values(WORKFLOW_PHASES).find((phase) => phase.agentId === agentId) ?? null;
}

export function phaseForStageKey(stageKey: string): WorkflowPhaseDefinition | null {
  return Object.values(WORKFLOW_PHASES).find((phase) => phase.stageKey === stageKey) ?? null;
}
