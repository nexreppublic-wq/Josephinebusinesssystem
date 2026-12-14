import type { ActivityEventV1 } from "../../../schemas/activity/v1/activity-event.schema.js";

export interface ActivityEventService {
  record(event: ActivityEventV1): Promise<void>;
  getTimeline(
    aggregateType: string,
    aggregateId: string,
  ): Promise<readonly ActivityEventV1[]>;
}

