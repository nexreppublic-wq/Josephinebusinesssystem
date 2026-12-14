import type { SqlExecutor } from "../../../database/database.js";
import { SqlWorkflowStore } from "../../../database/repositories/workflow-store.js";
import {
  ActivityEventV1Schema,
  type ActivityEventV1,
} from "../../../schemas/activity/v1/activity-event.schema.js";

export class SqlActivityEventService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async record(event: unknown): Promise<ActivityEventV1> {
    const validated = ActivityEventV1Schema.parse(event);
    await this.#store.insertActivityEvent(validated);
    return validated;
  }

  async history(aggregateType: string, aggregateId: string) {
    return this.#store.listActivityEvents(aggregateType, aggregateId);
  }
}

