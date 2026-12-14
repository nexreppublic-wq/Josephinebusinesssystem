import type { SqlExecutor } from "../../../database/database.js";
import { SqlWorkflowStore } from "../../../database/repositories/workflow-store.js";
import {
  AgentRegistryEntryV1Schema,
  type AgentRegistryEntryV1,
} from "../../../schemas/agent/v1/agent-registry.schema.js";

import { WorkflowAuthorizationError, WorkflowNotFoundError } from "../../workflow-engine/errors.js";

export class SqlAgentRegistryService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async get(agentId: string): Promise<AgentRegistryEntryV1> {
    const agent = await this.#store.getAgent(agentId);
    if (!agent) throw new WorkflowNotFoundError("Agent", agentId);
    return AgentRegistryEntryV1Schema.parse(agent);
  }

  async assertExecutable(agentId: string): Promise<AgentRegistryEntryV1> {
    const agent = await this.get(agentId);
    if (agent.status !== "LIVE") {
      throw new WorkflowAuthorizationError(
        `Agent ${agentId} is ${agent.status} and cannot execute.`,
      );
    }
    return agent;
  }
}

