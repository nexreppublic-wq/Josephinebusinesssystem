import type { ActivityEventV1 } from "../../../schemas/activity/v1/activity-event.schema.js";

export interface ActivityEventRepository {
  append(event: ActivityEventV1): Promise<void>;
  listByAggregate(
    aggregateType: string,
    aggregateId: string,
  ): Promise<readonly ActivityEventV1[]>;
}

