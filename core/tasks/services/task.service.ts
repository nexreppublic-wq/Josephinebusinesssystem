import type { TaskV1 } from "../../../schemas/task/v1/task.schema.js";

export interface TaskService {
  getTask(taskId: string): Promise<TaskV1>;
  listCampaignTasks(campaignId: string): Promise<readonly TaskV1[]>;
  saveTask(task: TaskV1): Promise<void>;
}

