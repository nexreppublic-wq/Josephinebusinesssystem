import type { AgentOutputV1 } from "../../../schemas/agent/v1/agent-output.schema.js";
import type {
  AgentRegistryEntryV1,
  AgentRegistryV1,
} from "../../../schemas/agent/v1/agent-registry.schema.js";
import type { AgentRunV1 } from "../../../schemas/agent/v1/agent-run.schema.js";

export interface AgentDataService {
  getRegistry(): Promise<AgentRegistryV1>;
  getAgent(agentId: string): Promise<AgentRegistryEntryV1>;
  saveRun(agentRun: AgentRunV1): Promise<void>;
  saveOutput(agentOutput: AgentOutputV1): Promise<void>;
}

