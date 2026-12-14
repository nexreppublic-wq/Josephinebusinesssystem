import type { HandoffV1 } from "../../../schemas/handoff/v1/handoff.schema.js";

export interface HandoffService {
  create(handoff: HandoffV1): Promise<void>;
  get(handoffId: string): Promise<HandoffV1>;
  accept(handoff: HandoffV1): Promise<void>;
  complete(handoff: HandoffV1): Promise<void>;
}

