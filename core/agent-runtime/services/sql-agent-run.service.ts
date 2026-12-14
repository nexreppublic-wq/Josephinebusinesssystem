import type { SqlExecutor } from "../../../database/database.js";
import {
  SqlWorkflowStore,
  type AgentRunRecord,
} from "../../../database/repositories/workflow-store.js";
import {
  AgentRunV1Schema,
  type AgentRunStatus,
  type AgentRunV1,
} from "../../../schemas/agent/v1/agent-run.schema.js";

import { WorkflowNotFoundError } from "../../workflow-engine/errors.js";

export class SqlAgentRunService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async start(run: unknown): Promise<AgentRunV1> {
    const validated = AgentRunV1Schema.parse(run);
    await this.#store.insertAgentRun(validated);
    return validated;
  }

  async get(runId: string): Promise<AgentRunRecord> {
    const run = await this.#store.getAgentRun(runId);
    if (!run) throw new WorkflowNotFoundError("Agent Run", runId);
    return run;
  }

  async finish(
    runId: string,
    status: Extract<AgentRunStatus, "SUCCEEDED" | "FAILED" | "CANCELLED">,
    finishedAt: string,
    error: Record<string, unknown> | null,
  ): Promise<void> {
    await this.get(runId);
    await this.#store.setAgentRunResult(runId, status, finishedAt, error);
  }
}

