import type { RoutingDecisionV1 } from "../../../schemas/orchestrator/v1/routing-decision.schema.js";

export interface RoutingDecisionRepository {
  findByRequestId(requestId: string): Promise<RoutingDecisionV1 | null>;
  findByIdempotencyKey(idempotencyKey: string): Promise<RoutingDecisionV1 | null>;
  listByConversation(conversationId: string): Promise<readonly RoutingDecisionV1[]>;
  save(decision: RoutingDecisionV1): Promise<void>;
}
