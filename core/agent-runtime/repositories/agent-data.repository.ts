import type { AgentOutputV1 } from "../../../schemas/agent/v1/agent-output.schema.js";
import type {
  AgentRegistryEntryV1,
  AgentRegistryV1,
} from "../../../schemas/agent/v1/agent-registry.schema.js";
import type { AgentRunV1 } from "../../../schemas/agent/v1/agent-run.schema.js";

export interface AgentRegistryRepository {
  getRegistry(): Promise<AgentRegistryV1>;
  findEntry(agentId: string): Promise<AgentRegistryEntryV1 | null>;
  saveEntry(entry: AgentRegistryEntryV1): Promise<void>;
}

export interface AgentRunRepository {
  findById(agentRunId: string): Promise<AgentRunV1 | null>;
  listByTask(taskId: string): Promise<readonly AgentRunV1[]>;
  save(agentRun: AgentRunV1): Promise<void>;
}

export interface AgentOutputRepository {
  findById(agentOutputId: string): Promise<AgentOutputV1 | null>;
  listByRun(agentRunId: string): Promise<readonly AgentOutputV1[]>;
  save(agentOutput: AgentOutputV1): Promise<void>;
}

