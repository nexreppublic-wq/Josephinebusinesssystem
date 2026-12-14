import type {
  OwnerStrategyContextSourceV1,
  OwnerStrategyRunV1,
  OwnerStrategySessionV1,
} from "../../../schemas/advisory/v1/owner-strategy-session.schema.js";
import type { OwnerStrategyContextV1 } from "../../../schemas/advisory/v1/owner-strategy-context.schema.js";

export interface PreparedOwnerStrategySession {
  session: OwnerStrategySessionV1;
  run: OwnerStrategyRunV1;
  context: OwnerStrategyContextV1;
  sources: readonly OwnerStrategyContextSourceV1[];
}

export interface OwnerStrategyRepository {
  findPreparedByRequestId(requestId: string): Promise<PreparedOwnerStrategySession | null>;
  findPreparedByRunId(runId: string): Promise<PreparedOwnerStrategySession | null>;
  insertPrepared(value: PreparedOwnerStrategySession): Promise<boolean>;
}
