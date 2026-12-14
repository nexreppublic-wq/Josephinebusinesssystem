import type { SqlExecutor } from "../../../database/database.js";
import {
  SqlWorkflowStore,
  type AgentOutputRecord,
} from "../../../database/repositories/workflow-store.js";
import { AgentOutputV1Schema, type AgentOutputV1 } from "../../../schemas/agent/v1/agent-output.schema.js";

import { WorkflowAuthorizationError, WorkflowNotFoundError } from "../../workflow-engine/errors.js";

export class SqlAgentOutputService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async create(output: unknown): Promise<AgentOutputV1> {
    const validated = AgentOutputV1Schema.parse(output);
    const run = await this.#store.getAgentRun(validated.agentRunId);
    if (!run) throw new WorkflowNotFoundError("Agent Run", validated.agentRunId);
    if (
      run.agentId !== validated.agentId ||
      run.campaignId !== validated.campaignId ||
      run.taskId !== validated.taskId
    ) {
      throw new WorkflowAuthorizationError("Agent Output does not match its Agent Run ownership.");
    }
    await this.#store.insertAgentOutput(validated);
    return validated;
  }

  async get(outputId: string): Promise<AgentOutputRecord> {
    const output = await this.#store.getAgentOutput(outputId);
    if (!output) throw new WorkflowNotFoundError("Agent Output", outputId);
    return output;
  }
}

