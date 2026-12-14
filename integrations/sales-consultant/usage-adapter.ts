import type { ApplicationDatabase } from "../../database/database.js";
import {
  ProviderUsageRecordV1Schema,
  ProviderUsageService,
  type ProviderUsageRecordV1,
} from "../../core/usage/provider-usage.service.js";

export class SalesUsageAdapter {
  readonly #service: ProviderUsageService;
  constructor(readonly database: ApplicationDatabase) {
    this.#service = new ProviderUsageService(database);
  }

  async record(raw: unknown): Promise<boolean> {
    const record = ProviderUsageRecordV1Schema.parse(raw);
    if (record.agentKey !== "sales-consultant") throw new Error("SALES_USAGE_WRONG_AGENT");
    return await this.#service.ingest(record);
  }

  async summary(now?: Date) {
    const summary = await this.#service.summary(now);
    return {
      ...summary,
      sales: summary.perAgentUsage.find((entry) => entry.agentId === "sales-consultant") ?? {
        agentId: "sales-consultant", totalTokens: 0, costUsd: 0,
      },
    };
  }
}

export type SalesProviderUsageRecord = ProviderUsageRecordV1;
