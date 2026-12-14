import type { ApplicationDatabase } from "../../database/database.js";
import { MetaPerformanceSnapshotV1Schema, type Metric } from "../../schemas/meta/v1/meta.schema.js";
import { ProviderUsageService } from "../usage/provider-usage.service.js";

type SourceState = "CONNECTED" | "NOT_CONNECTED" | "NO_DATA" | "UNAVAILABLE";

function metric(value: Metric | undefined) {
  return value ?? { value: null, provenance: "UNAVAILABLE" as const, source: null };
}

export class OwnerAnalyticsService {
  constructor(private readonly database: ApplicationDatabase) {}

  async snapshot() {
    const [connection, storedSnapshot, businessCounts, salesCounts, usage] = await Promise.all([
      this.database.query<{ status: string; connectionId: string | null; adAccountId: string | null }>(
        `SELECT c.status,c.connection_id::text AS "connectionId",c.ad_account_id AS "adAccountId"
         FROM meta_workspaces w LEFT JOIN workspace_meta_connections c ON c.workspace_id=w.id
         WHERE w.deployment_default=true LIMIT 1`,
      ),
      this.database.query<{ payload: unknown }>(
        `SELECT payload FROM meta_performance_snapshots
         WHERE evidence_kind='REAL' ORDER BY captured_at DESC LIMIT 1`,
      ),
      this.database.query<{ campaigns: number; tasks: number; approvals: number; assets: number; outputs: number }>(
        `SELECT
          (SELECT count(*)::int FROM campaigns WHERE COALESCE(metadata->>'cleanupArchived','false')<>'true') AS campaigns,
          (SELECT count(*)::int FROM tasks t JOIN campaigns c ON c.id=t.campaign_id
            WHERE COALESCE(c.metadata->>'cleanupArchived','false')<>'true') AS tasks,
          (SELECT count(*)::int FROM approvals a LEFT JOIN campaigns c ON c.id=a.campaign_id
            WHERE COALESCE(c.metadata->>'cleanupArchived','false')<>'true') AS approvals,
          (SELECT count(*)::int FROM asset_references) AS assets,
          (SELECT count(*)::int FROM agent_outputs o JOIN campaigns c ON c.id=o.campaign_id
            WHERE COALESCE(c.metadata->>'cleanupArchived','false')<>'true') AS outputs`,
      ),
      this.database.query<{ leads: number; humanOwned: number; waitingHuman: number; won: number; lost: number }>(
        `SELECT count(*)::int AS leads,
          count(*) FILTER (WHERE owner_mode='HUMAN')::int AS "humanOwned",
          count(*) FILTER (WHERE owner_mode='WAITING_HUMAN')::int AS "waitingHuman",
          count(*) FILTER (WHERE snapshot->'state'->>'outcome'='WON' OR snapshot->'state'->>'lead_stage'='WON')::int AS won,
          count(*) FILTER (WHERE snapshot->'state'->>'outcome'='LOST' OR snapshot->'state'->>'lead_stage'='LOST')::int AS lost
         FROM sales_runtime_snapshots WHERE source='STUDENT_RUNTIME'`,
      ),
      new ProviderUsageService(this.database).summary(),
    ]);

    const metaConnection = connection.rows[0] ?? null;
    const parsed = storedSnapshot.rows[0]
      ? MetaPerformanceSnapshotV1Schema.safeParse(storedSnapshot.rows[0].payload)
      : null;
    const snapshot = parsed?.success ? parsed.data : null;
    const account = snapshot?.entities.find(entity => entity.level === "account") ?? null;
    const adsSource: SourceState = metaConnection?.status !== "CONNECTED"
      ? "NOT_CONNECTED"
      : snapshot ? "CONNECTED" : "NO_DATA";
    const crm = salesCounts.rows[0] ?? { leads: 0, humanOwned: 0, waitingHuman: 0, won: 0, lost: 0 };
    const business = businessCounts.rows[0] ?? { campaigns: 0, tasks: 0, approvals: 0, assets: 0, outputs: 0 };

    return {
      generatedAt: new Date().toISOString(),
      sources: {
        marketing: business.campaigns || business.outputs ? "CONNECTED" : "NO_DATA",
        brand: business.assets ? "CONNECTED" : "NO_DATA",
        metaAds: adsSource,
        sales: crm.leads ? "CONNECTED" : "NO_DATA",
        revenue: "UNAVAILABLE" as SourceState,
      },
      business,
      ads: {
        status: adsSource,
        capturedAt: snapshot?.capturedAt ?? null,
        dateRange: snapshot?.dateRange ?? null,
        currency: account?.currency ?? snapshot?.entities[0]?.currency ?? null,
        spend: metric(account?.metrics.spend),
        impressions: metric(account?.metrics.impressions),
        reach: metric(account?.metrics.reach),
        clicks: metric(account?.metrics.clicks),
        ctr: metric(account?.metrics.ctr),
        cpc: metric(account?.metrics.cpc),
        cpm: metric(account?.metrics.cpm),
        leads: metric(account?.metrics.leads),
        cpl: metric(account?.metrics.cpl),
      },
      sales: crm,
      revenue: { status: "UNAVAILABLE", value: null, reason: "NO_CONFIRMED_REVENUE_SOURCE" },
      roas: { status: "UNAVAILABLE", value: null, reason: "CONFIRMED_REVENUE_AND_SPEND_REQUIRED" },
      roi: { status: "UNAVAILABLE", value: null, reason: "CONFIRMED_REVENUE_AND_COST_REQUIRED" },
      usage: { status: "CONNECTED", totalTokens: usage.usage.totalTokens, costUsd: usage.usage.costUsd, callCount: usage.callCount },
    };
  }
}
