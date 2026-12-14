import type { CampaignStageStatus } from "../../schemas/campaign/v1/campaign-stage.schema.js";
import type { TaskStatus } from "../../schemas/task/v1/task.schema.js";

import { InvalidStateTransitionError } from "./errors.js";

const campaignStageTransitions: Readonly<
  Record<CampaignStageStatus, ReadonlySet<CampaignStageStatus>>
> = {
  PENDING: new Set(["READY", "CANCELLED"]),
  READY: new Set(["IN_PROGRESS", "BLOCKED", "CANCELLED"]),
  IN_PROGRESS: new Set(["AWAITING_APPROVAL", "READY", "BLOCKED", "CANCELLED"]),
  BLOCKED: new Set(["READY", "IN_PROGRESS", "CANCELLED"]),
  AWAITING_APPROVAL: new Set(["APPROVED", "READY", "IN_PROGRESS", "BLOCKED", "CANCELLED"]),
  APPROVED: new Set(["COMPLETED"]),
  COMPLETED: new Set(),
  CANCELLED: new Set(),
  NOT_AVAILABLE: new Set(["PENDING", "CANCELLED"]),
};

const taskTransitions: Readonly<Record<TaskStatus, ReadonlySet<TaskStatus>>> = {
  TODO: new Set(["READY", "CANCELLED"]),
  READY: new Set(["IN_PROGRESS", "BLOCKED", "CANCELLED"]),
  IN_PROGRESS: new Set(["AWAITING_APPROVAL", "READY", "BLOCKED", "CANCELLED"]),
  BLOCKED: new Set(["READY", "IN_PROGRESS", "CANCELLED"]),
  AWAITING_APPROVAL: new Set(["COMPLETED", "READY", "IN_PROGRESS", "BLOCKED", "CANCELLED"]),
  COMPLETED: new Set(),
  CANCELLED: new Set(),
};

export function assertCampaignStageTransition(
  from: CampaignStageStatus,
  to: CampaignStageStatus,
): void {
  if (!campaignStageTransitions[from].has(to)) {
    throw new InvalidStateTransitionError("Campaign Stage", from, to);
  }
}

export function assertTaskTransition(from: TaskStatus, to: TaskStatus): void {
  if (!taskTransitions[from].has(to)) {
    throw new InvalidStateTransitionError("Task", from, to);
  }
}

export function listCampaignStageTransitions(status: CampaignStageStatus) {
  return [...campaignStageTransitions[status]];
}

export function listTaskTransitions(status: TaskStatus) {
  return [...taskTransitions[status]];
}
