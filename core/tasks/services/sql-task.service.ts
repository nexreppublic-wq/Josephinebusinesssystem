import type { SqlExecutor } from "../../../database/database.js";
import {
  SqlWorkflowStore,
  type TaskRecord,
} from "../../../database/repositories/workflow-store.js";
import type { TaskStatus } from "../../../schemas/task/v1/task.schema.js";
import { TaskV1Schema, type TaskV1 } from "../../../schemas/task/v1/task.schema.js";

import { WorkflowAuthorizationError, WorkflowNotFoundError } from "../../workflow-engine/errors.js";
import { assertTaskTransition } from "../../workflow-engine/state-machine.js";

export class SqlTaskService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async create(task: unknown): Promise<TaskV1> {
    const validated = TaskV1Schema.parse(task);
    if (!(await this.#store.getCampaign(validated.campaignId))) {
      throw new WorkflowNotFoundError("Campaign", validated.campaignId);
    }
    await this.#store.insertTask(validated);
    return validated;
  }

  async get(taskId: string): Promise<TaskRecord> {
    const task = await this.#store.getTask(taskId);
    if (!task) throw new WorkflowNotFoundError("Task", taskId);
    return task;
  }

  async transition(taskId: string, to: TaskStatus, now: string): Promise<void> {
    const task = await this.get(taskId);
    assertTaskTransition(task.status, to);
    await this.#store.setTaskStatus(taskId, to, now);
  }

  async assertOwnedBy(taskId: string, agentId: string): Promise<TaskRecord> {
    const task = await this.get(taskId);
    if (task.assignedAgentId !== agentId) {
      throw new WorkflowAuthorizationError(
        `Task ${taskId} belongs to ${task.assignedAgentId ?? "no agent"}, not ${agentId}.`,
      );
    }
    return task;
  }

  async completeAfterApproval(
    taskId: string,
    agentId: string,
    approvalId: string,
    now: string,
  ): Promise<void> {
    const task = await this.assertOwnedBy(taskId, agentId);
    const approval = await this.#store.getApproval(approvalId);
    if (!approval || approval.status !== "APPROVED" || approval.subjectType !== "AGENT_OUTPUT") {
      throw new WorkflowAuthorizationError("Task completion requires an approved Agent Output.");
    }
    const output = await this.#store.getAgentOutput(approval.subjectId);
    if (!output || output.taskId !== task.id || output.agentId !== agentId) {
      throw new WorkflowAuthorizationError(
        "Approved Agent Output does not authorize this Task completion.",
      );
    }
    await this.transition(taskId, "COMPLETED", now);
  }
}
