import type { OwnerStrategyChatViewV1 } from "../../../schemas/advisory/v1/owner-strategy-chat.schema.js";

export interface OwnerStrategyChatPresentationDependencies {
  t: (key: string, variables?: Record<string, string>) => string;
  esc: (value: unknown) => string;
  employeeName: (agentId: string) => string;
}

export function ownerStrategySessionMarkup(
  view: OwnerStrategyChatViewV1,
  dependencies: OwnerStrategyChatPresentationDependencies,
): string;

export function bindOwnerStrategyRetry(root: ParentNode, dependencies: {
  api: (path: string, options?: RequestInit) => Promise<unknown>;
  t: OwnerStrategyChatPresentationDependencies["t"];
  notify: (message: string) => void;
  onUpdated: (value: unknown) => Promise<void>;
}): void;
