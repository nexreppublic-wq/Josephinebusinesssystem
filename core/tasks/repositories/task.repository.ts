import type { TaskV1 } from "../../../schemas/task/v1/task.schema.js";

export interface TaskRepository {
  findById(taskId: string): Promise<TaskV1 | null>;
  listByCampaign(campaignId: string): Promise<readonly TaskV1[]>;
  save(task: TaskV1): Promise<void>;
}

