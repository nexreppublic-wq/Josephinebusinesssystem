import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { z } from "zod";
import { ProviderUsageService } from "../../core/usage/provider-usage.service.js";

import type { ApplicationDatabase } from "../../database/database.js";
import { loadAdsCapabilityWrapper } from "../../core/agent-runtime/capabilities/ads-specialist-capability-wrapper.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import type { OrchestratedAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import {validRecordedRevision} from '../../core/workflow-engine/revision-state.js';
import { DeploymentConfigurationService, budgetState, TimezoneSchema } from "../../core/deployment-config/configuration.js";
import { resolveWorkingLanguage } from "../../core/deployment-config/working-language.js";
import { DevelopmentCleanupService } from "../../core/deployment-config/development-cleanup.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import { OwnerStrategyChatDeliveryService } from "../../core/advisory/services/owner-strategy-chat-delivery.service.js";
import { OwnerStrategyWorkerRepository } from "../../core/advisory/repositories/owner-strategy-worker.repository.js";
import { DashboardBusinessIdentityService } from "./dashboard-business-identity.service.js";
import { loadWhatsAppChannelConfiguration } from "../../integrations/whatsapp-cloud/config.js";
import { OpenAIProviderConnectionService } from "../../core/provider-connection/openai-provider-connection.service.js";
import { OwnerAnalyticsService } from "../../core/analytics/owner-analytics.service.js";
import type { IndividualAgentDiscussionPort } from "../../core/collaboration/individual-agent-discussion.service.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { CompanyBrainContentV1Schema } from "../../schemas/company-brain/v1/company-brain-version.schema.js";
import { adsHumanFieldConflictTriggers, buildAdsAuthorizedHumanResolutions, type AdsHumanConflictTrigger } from "../../core/missing-input/ads-human-input-authority.js";
import { SqlContextBuilderRepository } from "../../core/context-builder/repositories/sql-context-builder.repository.js";
import { adsTimeoutRecoveryEvidence } from "../../core/missing-input/ads-timeout-recovery.js";
import { safePersistedFormalWorkflowFailure } from "../../core/collaboration/formal-workflow-failure.js";
import {
  FormalWorkflowTaskRetryError,
  FormalWorkflowTaskRetryService,
} from "../../core/collaboration/formal-workflow-task-retry.service.js";
import { safePersistedAdsValidationFailure } from "../../core/diagnostics/ads-validation-diagnostic.js";

const dashboardConfigPath = fileURLToPath(new URL("../../config/dashboard.config.json", import.meta.url));
const projectConfigPath = fileURLToPath(new URL("../../config/project.config.json", import.meta.url));

const DashboardConfigSchema = z.object({
  schemaVersion: z.literal("1.0.0"), productName: z.string().min(1), shortName: z.string().min(1).max(8),
  previewLabel: z.string().min(1), supportingText: z.string().min(1),
  profile: z.object({ displayName: z.string().min(1).max(120), timezone: TimezoneSchema.optional() }).strict(),
  branding: z.object({companyName:z.string(),systemName:z.string(),logo:z.string()}).strict(),
  usage: z.object({ currency: z.literal("USD"), monthlyBudgetTarget: z.number().positive() }).strict(),
  employeeAvatars: z.record(z.string(), z.string().startsWith("/")).refine((value) =>
    ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"].every((key) => key in value)),
  theme: z.object({ primary: z.string(), secondary: z.string() }).strict(),
}).strict();
const ApprovalDecisionSchema = z.object({
  action: z.enum(["APPROVE", "REJECT", "REQUEST_REVISION"]),
  note: z.string().trim().max(2_000).optional().default(""),
}).strict().refine(value => value.action === "APPROVE" || Boolean(value.note.trim()), {
  path: ["note"], message: "Human feedback is required for reject or revision.",
});
const NewCampaignSchema = z.object({
  name: z.string().trim().min(1).max(250),
  objective: z.string().trim().min(1).max(5_000),
}).strict();
type JsonMap = Record<string, unknown>;

function objectOrEmpty(value: unknown): JsonMap {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonMap : {};
}

async function salesImplementationStatus(packageVersion: string): Promise<string> {
  try {
    const packageEntry = import.meta.resolve("ai-sales-consultant-master");
    const packageRoot = new URL("../../", packageEntry);
    const [packageValue, capabilityTruth] = await Promise.all([
      readFile(new URL("package.json", packageRoot), "utf8").then(JSON.parse) as Promise<JsonMap>,
      readFile(new URL(`release/capability-truth.v${packageVersion}.json`, packageRoot), "utf8").then(JSON.parse) as Promise<JsonMap>,
    ]);
    const capabilities = objectOrEmpty(capabilityTruth.capabilities);
    return packageValue.version === packageVersion
      && capabilityTruth.version === packageVersion
      && capabilities.local_sales_core === "READY"
      ? "READY"
      : "PLACEHOLDER_ONLY";
  } catch {
    return "PLACEHOLDER_ONLY";
  }
}

/** Dynamic Sales Consultant status (Owner P17 pattern): Company Brain, Provider, Sales runtime and WhatsApp mode. */
export type SalesConsultantLiveStatus = {
  readiness?: string;
  runtime?: string;
  companyBrain?: string;
  provider?: string;
  whatsappConnected?: boolean;
  /** WhatsApp Vault mode; only CONTROLLED_AI and ALL_AI let the AI reply to customers. */
  whatsappMode?: string | null;
  /** Set when the WhatsApp channel failed to load; the card then stays fail-closed. */
  whatsappUnavailable?: boolean;
};

/** True only when every dynamic source proves the Sales Consultant is replying to WhatsApp customers. */
export function salesConsultantAiLive(status: SalesConsultantLiveStatus | null): boolean {
  return status?.readiness === "READY" && status.runtime === "READY" && status.companyBrain === "ACTIVE"
    && status.provider === "CONNECTED" && status.whatsappConnected === true && status.whatsappUnavailable !== true
    && (status.whatsappMode === "CONTROLLED_AI" || status.whatsappMode === "ALL_AI");
}

/** Student cloud: the live Sales status plus the WhatsApp Vault mode; a failed channel load stays fail-closed. */
export function salesStatusWithWhatsAppMode(sales: SalesConsultantLiveStatus,
  whatsapp: { status: { state: string }; unavailableCode: string | null }): SalesConsultantLiveStatus {
  return { ...sales, whatsappMode: whatsapp.status.state, whatsappUnavailable: whatsapp.unavailableCode !== null };
}

export function employeeDisplayState(
  agentId: string,
  packageVersion: string,
  implementationStatus: string,
  registryStatus: string,
  companyBrainReady: boolean,
  providerConnected: boolean,
  salesStatus: SalesConsultantLiveStatus | null = null,
) {
  if (!providerConnected) {
    return { state: "OPENAI_NOT_CONNECTED", label: "OpenAI not connected", tone: "offline" };
  }
  if (!companyBrainReady) {
    return { state: "WAITING_FOR_COMPANY_BRAIN", label: "Waiting for Company Brain", tone: "offline" };
  }
  if (agentId === "sales-consultant") {
    if (registryStatus === "LIVE" && packageVersion === "0.3.4" && implementationStatus === "READY") {
      if (salesConsultantAiLive(salesStatus)) {
        return { state: "LIVE", label: "Live", tone: "live",
          homePresentation: { badgeState: "LIVE", footerState: "LIVE", tone: "live" } };
      }
      return {
        state: "NOT_CONFIGURED",
        label: "Not configured",
        tone: "offline",
        homePresentation: {
          badgeState: "NOT_CONFIGURED",
          footerState: "NOT_CONNECTED",
          tone: "offline",
        },
      };
    }
    return { state: "PENDING_MIGRATION", label: "Pending migration · Not live", tone: "pending" };
  }
  if (registryStatus !== "LIVE") {
    return { state: "NOT_CONFIGURED", label: "Not configured", tone: "offline" };
  }
  if (["marketing-manager", "brand-ambassador", "ads-specialist"].includes(agentId) && packageVersion === "1.0.0" && implementationStatus === "READY") {
    return { state: "LIVE", label: "Live", tone: "live" };
  }
  return { state: "PENDING_MIGRATION", label: "Pending migration · Not live", tone: "pending" };
}

export class DashboardDataService {
  readonly #database: ApplicationDatabase;
  readonly #now: () => string;
  readonly #agentExecutor: OrchestratedAgentExecutor | null;
  readonly #individualDiscussion: IndividualAgentDiscussionPort | null;
  readonly #runningTasks=new Set<string>();

  constructor(
    database: ApplicationDatabase,
    now: () => string = () => new Date().toISOString(),
    agentExecutor: OrchestratedAgentExecutor | null = null,
    individualDiscussion: IndividualAgentDiscussionPort | null = null,
    readonly cloudConfiguration?: import("../../core/deployment-config/student-cloud-contract.js").StudentCloudConfigurationContract,
    readonly salesStatusResolver?: () => Promise<SalesConsultantLiveStatus>,
  ) {
    this.#database = database;
    this.#now = now;
    this.#agentExecutor = agentExecutor;
    this.#individualDiscussion = individualDiscussion;
    if(cloudConfiguration && cloudConfiguration.db!==database)throw new Error("CLOUD_CONFIGURATION_DATABASE_MISMATCH");
  }

  async config(acceptVersion?:unknown) {
    const defaults=DashboardConfigSchema.parse(JSON.parse(await readFile(dashboardConfigPath,"utf8")));
    const snapshot=this.cloudConfiguration ? await this.cloudConfiguration.read(acceptVersion) : await new DeploymentConfigurationService(this.#database).snapshot();
    const settings=snapshot.content;
    const businessIdentity=await new DashboardBusinessIdentityService(this.#database,this.#now).get();
    const branding={companyName:businessIdentity.companyName,systemName:businessIdentity.systemName,logo:businessIdentity.logo};
    const productName=`${businessIdentity.companyName} ${businessIdentity.systemName}`;
    return {...defaults,...settings,branding,businessIdentity,
      theme:{primary:businessIdentity.primaryColor,secondary:businessIdentity.secondaryColor,accent:businessIdentity.accentColor,
        primarySoft:businessIdentity.primarySoft,secondarySoft:businessIdentity.secondarySoft,
        onPrimary:businessIdentity.onPrimary,onSecondary:businessIdentity.onSecondary,
        text:businessIdentity.brandText,surface:businessIdentity.brandSurface},
      productName,shortName:businessIdentity.companyName.split(/\s+/).slice(0,2).map(part=>part[0]).join("").toUpperCase(),
      employeeAvatars:Object.fromEntries(Object.entries(defaults.employeeAvatars).map(([key,value])=>[key,settings.employees[key as keyof typeof settings.employees]?.avatar||value])),
      revision:snapshot.revision,...(this.cloudConfiguration ? {contractVersion:(snapshot as {contractVersion:string}).contractVersion,extensionDigest:(snapshot as {extensionDigest:string}).extensionDigest}: {})};
  }

  async saveSettings(input:unknown,acceptVersion?:unknown) {
    const value=z.object({content:z.unknown(),revision:z.number().int().positive(),...(this.cloudConfiguration?{extensionDigest:z.string().regex(/^[a-f0-9]{64}$/).optional()}: {})}).strict().parse(input);
    if(this.cloudConfiguration)await this.cloudConfiguration.saveGeneral({version:acceptVersion,content:value.content,expectedRevision:value.revision,...(typeof value.extensionDigest==="string"?{extensionDigest:value.extensionDigest}: {})});
    else await new DeploymentConfigurationService(this.#database).save(value.content,value.revision);
    return this.config(acceptVersion);
  }
  async systemStatus() {
    const migrations=await this.#database.query<{version:string}>("SELECT version FROM schema_migrations ORDER BY version");
    const whatsApp=loadWhatsAppChannelConfiguration(process.env);
    const providerConnection = await new OpenAIProviderConnectionService(this.#database).status();
    const project=JSON.parse(await readFile(projectConfigPath,"utf8")) as {dashboardVersion?:string;buildStatus?:string};
    return {dashboardVersion:project.dashboardVersion??"UNKNOWN",releaseStatus:project.buildStatus??"UNKNOWN",architectureVersion:"1.0 APPROVED / FROZEN",
      databaseStatus:"CONNECTED",environment:process.env.NODE_ENV==="production"?"OWNER_UAT_PRODUCTION":"LOCAL_DEVELOPMENT",packages:(await this.employees()).map(row=>({agentId:row.agentId,version:row.packageVersion,status:row.state})),
      migrations:migrations.rows.map(row=>row.version),providerConfigured:providerConnection.status==="CONNECTED",providerConnection,metaLaunch:"NOT_ENABLED",
      whatsapp:{softwareCore:"PASS",configuration:whatsApp.valid?"CONFIGURED_UNVERIFIED":"NOT_CONFIGURED",
        realChannel:"NOT_CONNECTED",waba:whatsApp.valid?"CONFIGURED_UNVERIFIED":"NOT_CONFIGURED",
        phone:whatsApp.valid?"CONFIGURED_UNVERIFIED":"NOT_CONFIGURED",webhook:whatsApp.valid?"CONFIGURED_UNVERIFIED":"NOT_CONFIGURED",
        coexistence:"UNVERIFIED",configuredFields:9-whatsApp.missing.length,requiredFields:9,missing:whatsApp.missing}};
  }
  async securityStatus() {
    const sensitive=[process.env.AI_PROVIDER_API_KEY,process.env.OPENAI_API_KEY,process.env.OPENAI_CREDENTIAL_ENCRYPTION_KEY,process.env.META_ACCESS_TOKEN,process.env.META_SYSTEM_USER_ACCESS_TOKEN,
      process.env.META_APP_SECRET,process.env.WHATSAPP_ACCESS_TOKEN,process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN,process.env.DATABASE_URL]
      .filter((value):value is string=>Boolean(value));
    const tables=["company_brains","company_brain_versions","company_brain_entries","campaigns","campaign_stages","tasks","agent_runs","agent_outputs","approvals","handoffs","conversations","messages","routing_decisions","activity_events","agent_run_context_traces","deployment_configuration","workspace_meta_connections","meta_credential_references","meta_performance_snapshots","meta_performance_analyses","meta_sync_records","openai_provider_connections"];
    const findings:string[]=[];let records=0;
    for(const table of tables) {
      const rows=await this.#database.query<{value:string}>(`SELECT row_to_json(x)::text AS value FROM ${table} x`);
      records+=rows.rowCount;
      for(const row of rows.rows){try{assertNoSecrets(row.value,"persisted data",sensitive);}catch{if(!findings.includes(table))findings.push(table);}}
    }
    const logFindings:string[]=[];
    for(const name of ["dashboard-preview.stdout.log","dashboard-preview.stderr.log"]) {
      try{assertNoSecrets(await readFile(new URL(`../../storage/${name}`,import.meta.url),"utf8"),"preview logs",sensitive);}catch(error){if(error instanceof Error&&error.name==="SecretExposureError")logFindings.push(name);}
    }
    return {status:findings.length||logFindings.length?"FAIL":"PASS",recordsScanned:records,tablesScanned:tables.length,findingTables:findings,logFindingFiles:logFindings,credentialContentReturned:false};
  }
  async cleanupPreview() { return new DevelopmentCleanupService(this.#database).preview(); }
  async classifyData(input:unknown) { return new DevelopmentCleanupService(this.#database).classify(input); }
  async cleanupData(input:unknown) { return new DevelopmentCleanupService(this.#database).archive(input); }
  async restoreData(input:unknown) { return new DevelopmentCleanupService(this.#database).restore(input); }

  async employees() {
    const rows = await this.#database.query<{ agentId: string; displayName: string; packageVersion: string; packagePath: string; registryStatus: string }>(
      `SELECT agent_id AS "agentId", display_name AS "displayName", package_version AS "packageVersion",
              package_path AS "packagePath", status AS "registryStatus" FROM agent_registry ORDER BY CASE agent_id
       WHEN 'marketing-manager' THEN 1 WHEN 'brand-ambassador' THEN 2 WHEN 'ads-specialist' THEN 3 ELSE 4 END`,
    );
    const authoritativeBrain = await resolveAuthoritativeActiveCompanyBrain(this.#database);
    const companyBrainReady = Boolean(authoritativeBrain);
    const providerConnected = (await new OpenAIProviderConnectionService(this.#database).status()).status === "CONNECTED";
    let salesStatus: SalesConsultantLiveStatus | null = null;
    if (this.salesStatusResolver) {
      try { salesStatus = await this.salesStatusResolver(); }
      catch { /* An unavailable status source keeps the Sales card fail-closed. */ }
    }
    return Promise.all(rows.rows.map(async (row) => {
      let implementationStatus = row.agentId === "sales-consultant"
        ? await salesImplementationStatus(row.packageVersion)
        : "PLACEHOLDER_ONLY";
      if (row.agentId !== "sales-consultant") {
        try {
          const manifestPath = fileURLToPath(new URL(`../../${row.packagePath}/manifest/manifest.json`, import.meta.url));
          implementationStatus = String(objectOrEmpty(JSON.parse(await readFile(manifestPath, "utf8"))).implementationStatus ?? implementationStatus);
        } catch { /* Missing agent manifest remains fail-closed. */ }
      }
      const counts = await this.#database.query<{ tasks: number; outputs: number }>(
        `SELECT (SELECT count(*)::int FROM tasks JOIN campaigns c ON c.id=tasks.campaign_id WHERE assigned_agent_id = $1 AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true') AS tasks,
                (SELECT count(*)::int FROM agent_outputs JOIN campaigns c ON c.id=agent_outputs.campaign_id WHERE agent_id = $1 AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true') AS outputs`, [row.agentId],
      );
      return { ...row, implementationStatus, readiness: {
          companyBrain: companyBrainReady ? "ACTIVE" : "WAITING_FOR_IMPORT",
          provider: providerConnected ? "CONNECTED" : "NOT_CONNECTED",
        }, ...employeeDisplayState(row.agentId, row.packageVersion, implementationStatus, row.registryStatus, companyBrainReady, providerConnected, salesStatus),
        ...(counts.rows[0] ?? { tasks: 0, outputs: 0 }) };
    }));
  }

  async home() {
    const [employees, counts, recent, tasks, approvals, usage] = await Promise.all([
      this.employees(),
      this.#database.query<{ campaigns: number; openTasks: number; pendingApprovals: number }>(
        `SELECT (SELECT count(*)::int FROM campaigns WHERE status = 'ACTIVE' AND COALESCE(metadata->>'cleanupArchived','false')<>'true') AS campaigns,
                (SELECT count(*)::int FROM tasks JOIN campaigns c ON c.id=tasks.campaign_id WHERE tasks.status NOT IN ('COMPLETED','CANCELLED') AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true') AS "openTasks",
                (SELECT count(*)::int FROM approvals LEFT JOIN campaigns c ON c.id=approvals.campaign_id WHERE approvals.status = 'PENDING' AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true') AS "pendingApprovals"`),
      this.#database.query<JsonMap>(
        `SELECT activity_events.id, activity_events.event_type AS "eventType",
                activity_events.occurred_at::text AS "occurredAt", campaigns.name AS "campaignName",
                activity_events.actor->>'type' AS "actorType", activity_events.actor->>'id' AS "agentId",
                agent_registry.display_name AS "agentName"
         FROM activity_events LEFT JOIN campaigns ON campaigns.id = activity_events.aggregate_id
         LEFT JOIN agent_registry ON agent_registry.agent_id = activity_events.actor->>'id'
         WHERE NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.id=activity_events.aggregate_id AND c.metadata->>'cleanupArchived'='true')
           AND activity_events.aggregate_type NOT IN ('CUSTOMER_RECORD','CUSTOMER_KEY','CUSTOMER_SETTINGS','CUSTOMER_AUDIT')
         ORDER BY activity_events.occurred_at DESC LIMIT 6`),
      this.#database.query<JsonMap>(
        `SELECT tasks.id, tasks.title, tasks.status, tasks.updated_at::text AS "updatedAt",
                campaigns.id AS "campaignId", campaigns.name AS "campaignName",
                agent_registry.display_name AS "agentName", tasks.assigned_agent_id AS "agentId"
         FROM tasks JOIN campaigns ON campaigns.id = tasks.campaign_id
         LEFT JOIN agent_registry ON agent_registry.agent_id = tasks.assigned_agent_id
         WHERE tasks.status NOT IN ('COMPLETED','CANCELLED') AND COALESCE(campaigns.metadata->>'cleanupArchived','false')<>'true' ORDER BY tasks.updated_at DESC LIMIT 5`),
      this.#database.query<JsonMap>(
        `SELECT approvals.id, approvals.status, approvals.requested_at::text AS "requestedAt",
                campaigns.name AS "campaignName", agent_outputs.output_type AS "outputType",
                agent_outputs.agent_id AS "agentId",
                agent_registry.display_name AS "agentName"
         FROM approvals LEFT JOIN campaigns ON campaigns.id = approvals.campaign_id
         LEFT JOIN agent_outputs ON approvals.subject_type = 'AGENT_OUTPUT' AND agent_outputs.id = approvals.subject_id
         LEFT JOIN agent_registry ON agent_registry.agent_id = agent_outputs.agent_id
         WHERE approvals.status = 'PENDING' AND COALESCE(campaigns.metadata->>'cleanupArchived','false')<>'true' ORDER BY approvals.requested_at DESC LIMIT 4`),
      this.providerUsage(),
    ]);
    const settings=await new DeploymentConfigurationService(this.#database).get();

    return {
      counts: counts.rows[0] ?? { campaigns: 0, openTasks: 0, pendingApprovals: 0 },
      employees, recent: recent.rows, tasks: tasks.rows, approvals: approvals.rows,
      usage: usage.usage, usageAccounting:usage,
      budget:budgetState(usage.usage.costUsd,settings.usage.monthlyBudgetTarget),perAgentUsage:usage.perAgentUsage,
      orchestratorUsage:{modelCalls:usage.records.filter(row=>row.agentKey==="orchestrator").length,
        totalTokens:usage.perAgentUsage.find(row=>row.agentId==="orchestrator")?.totalTokens??0,
        costUsd:usage.perAgentUsage.find(row=>row.agentId==="orchestrator")?.costUsd??0,currency:"USD",
        mode:usage.records.some(row=>row.agentKey==="orchestrator")?"EXPLICIT_PROVIDER_RUNS":"DETERMINISTIC_RULE_ROUTING"},
    };
  }

  async providerUsage() {
    const service=new ProviderUsageService(this.#database);
    await service.importRunEvidence(this.#database,"dashboard-runtime-db",null);
    await service.synchronizeOutbox();
    const summary=await service.summary(new Date(this.#now()));
    const settings=await new DeploymentConfigurationService(this.#database).get();
    return {...summary,budget:budgetState(summary.usage.costUsd,settings.usage.monthlyBudgetTarget)};
  }

  async campaigns() {
    return (await this.#database.query<JsonMap>(
      `SELECT campaigns.id, campaigns.name, campaigns.objective, campaigns.status,
              campaigns.updated_at::text AS "updatedAt", campaign_stages.stage_key AS "currentStage",
              count(DISTINCT tasks.id)::int AS "taskCount",
              CASE WHEN campaigns.metadata->'advertisingAssetSelection' IS NULL THEN 0 ELSE 1 END AS "selectedAssetCount",
              count(DISTINCT approvals.id) FILTER (WHERE approvals.status = 'PENDING')::int AS "pendingApprovals", campaigns.metadata
       FROM campaigns LEFT JOIN campaign_stages ON campaign_stages.id = campaigns.current_stage_id
       LEFT JOIN tasks ON tasks.campaign_id = campaigns.id LEFT JOIN approvals ON approvals.campaign_id = campaigns.id
       WHERE COALESCE(campaigns.metadata->>'cleanupArchived','false')<>'true'
       GROUP BY campaigns.id, campaign_stages.stage_key ORDER BY campaigns.updated_at DESC`)).rows;
  }

  async createCampaign(input: unknown) {
    const validated = NewCampaignSchema.parse(input);
    const brain = await this.#database.query<{ id: string }>("SELECT id FROM company_brains LIMIT 1");
    const companyBrainId = brain.rows[0]?.id;
    if (!companyBrainId) throw new DashboardNotFoundError("Company Brain not found.");
    const engine = new WorkflowEngineV1(this.#database, { now: this.#now });
    const campaign = await engine.createCampaign({ companyBrainId, ...validated });
    const settings=await new DeploymentConfigurationService(this.#database).get();
    await this.#database.query("UPDATE campaigns SET metadata=metadata || $2::jsonb WHERE id=$1",[campaign.campaignId,
      JSON.stringify({working_language:resolveWorkingLanguage({instruction:validated.objective,defaultLanguage:settings.language.aiWorking,userRequest:validated.objective}).language})]);
    const taskId = await engine.createMarketingTask(campaign.campaignId);
    return { ...campaign, taskId };
  }

  async campaign(id: string) {
    await this.assertVisibleCampaign(id);
    const campaign = await this.#database.query<JsonMap>(
      `SELECT id, name, objective, status, metadata, created_at::text AS "createdAt", updated_at::text AS "updatedAt"
       FROM campaigns WHERE id = $1`, [id]);
    if (!campaign.rows[0]) throw new DashboardNotFoundError("Campaign not found.");
    const [stages, tasks, outputs, activity] = await Promise.all([
      this.#database.query<JsonMap>(`SELECT id, stage_key AS "stageKey", name, position, status,
        assigned_agent_id AS "assignedAgentId" FROM campaign_stages WHERE campaign_id = $1 ORDER BY position`, [id]),
      this.#database.query<JsonMap>(`SELECT id, title, CASE WHEN status='READY' AND metadata->'revision'->>'state'='REVISION_REQUESTED' THEN 'REVISION_REQUESTED' ELSE status END AS status, priority, assigned_agent_id AS "assignedAgentId",
        updated_at::text AS "updatedAt" FROM tasks WHERE campaign_id = $1 ORDER BY updated_at DESC`, [id]),
      this.#database.query<JsonMap>(`SELECT id, output_type AS "outputType", summary, payload,
        created_at::text AS "createdAt" FROM agent_outputs WHERE campaign_id = $1 ORDER BY created_at DESC`, [id]),
      this.#database.query<JsonMap>(`SELECT id, event_type AS "eventType", occurred_at::text AS "occurredAt"
        FROM activity_events WHERE aggregate_id = $1 ORDER BY occurred_at DESC LIMIT 12`, [id]),
    ]);
    return { ...campaign.rows[0], stages: stages.rows, tasks: tasks.rows, outputs: outputs.rows, activity: activity.rows };
  }

  async task(id:string) {
    const row=(await this.#database.query<any>(`SELECT t.id,t.title,t.status,t.priority,t.created_at::text AS "createdAt",t.updated_at::text AS "updatedAt",
      t.assigned_agent_id AS "assignedAgentId",t.campaign_id AS "campaignId",t.campaign_stage_id AS "stageId",t.input,t.metadata,
      c.name AS "campaignName",s.status AS "stageStatus",s.position AS "stagePosition",
      (SELECT r.id FROM agent_runs r WHERE r.task_id=t.id ORDER BY r.attempt DESC LIMIT 1) AS "latestRunId",
      (SELECT r.status FROM agent_runs r WHERE r.task_id=t.id ORDER BY r.attempt DESC LIMIT 1) AS "latestRunStatus",
      (SELECT r.started_at::text FROM agent_runs r WHERE r.task_id=t.id ORDER BY r.attempt DESC LIMIT 1) AS "latestRunStartedAt",
      (SELECT r.finished_at::text FROM agent_runs r WHERE r.task_id=t.id ORDER BY r.attempt DESC LIMIT 1) AS "latestRunFinishedAt",
      (SELECT r.error FROM agent_runs r WHERE r.task_id=t.id ORDER BY r.attempt DESC LIMIT 1) AS "latestRunError"
      FROM tasks t JOIN campaigns c ON c.id=t.campaign_id LEFT JOIN campaign_stages s ON s.id=t.campaign_stage_id WHERE t.id=$1`,[id])).rows[0];
    if(!row)throw new DashboardNotFoundError('Task not found.');
    await this.assertVisibleCampaign(row.campaignId);
    const upstream=(await this.#database.query<any>(`SELECT s.id,s.stage_key AS "stageKey",s.status,t.id AS "taskId",t.title,t.status AS "taskStatus",
      (SELECT a.id FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE a.subject_type='AGENT_OUTPUT' AND o.task_id=t.id ORDER BY a.requested_at DESC LIMIT 1) AS "approvalId",
      (SELECT a.status FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE a.subject_type='AGENT_OUTPUT' AND o.task_id=t.id ORDER BY a.requested_at DESC LIMIT 1) AS "approvalStatus"
      FROM campaign_stages s LEFT JOIN tasks t ON t.campaign_stage_id=s.id WHERE s.campaign_id=$1 AND s.position<$2 ORDER BY s.position`,[row.campaignId,row.stagePosition??0])).rows;
    const blockers=upstream.filter(s=>!['APPROVED','COMPLETED'].includes(s.status)||s.approvalStatus!=='APPROVED');
    const missing=row.metadata?.missingInputRequest;
    const validRevision=row.metadata?.revision?.state==='REVISION_REQUESTED'?await validRecordedRevision(this.#database,id,row.metadata.revision):true;
    const providerReady=(await new OpenAIProviderConnectionService(this.#database).status()).status==='CONNECTED';
    const missingInputUnresolved=Boolean(missing&&missing.resolved!==true);
    let inputAuthorityFailure:null|{code:'ADS_HUMAN_INPUT_UPSTREAM_CONFLICT';fields:string[];
      triggers:Array<AdsHumanConflictTrigger&{field:string;outputType:string;sourcePath:string}>}=null;
    // Upstream creative-rights prose, shown on the page for reference only.
    let assetRightsReference:Array<{outputType:string;sourcePath:string;text:string}>=[];
    let authorizedBlockedRecoveryReady=false;
    let adsTimeoutRecovery:null|ReturnType<typeof adsTimeoutRecoveryEvidence>=null;
    if(row.assignedAgentId==='ads-specialist'&&missing?.resolved===true){
      const humanProvidedInputs=row.input?.confirmedTaskFacts?.humanProvidedInputs??{};
      const authority=buildAdsAuthorizedHumanResolutions({taskId:id,answers:humanProvidedInputs,
        evidence:row.metadata?.adsHumanInputResolutionEvidence,
        approvedUpstreamOutputs:await new SqlContextBuilderRepository(this.#database).listApprovedUpstreamOutputs(id)});
      if(authority?.conflictFields.length)inputAuthorityFailure={code:'ADS_HUMAN_INPUT_UPSTREAM_CONFLICT',fields:[...authority.conflictFields],
        triggers:authority.entries.filter(entry=>entry.state==='CONFLICT').flatMap(entry=>entry.conflictingEvidence.flatMap(row=>
          adsHumanFieldConflictTriggers(entry.field,entry.value,row.value).map(trigger=>({...trigger,field:entry.field,outputType:row.outputType,sourcePath:row.sourcePath})))).slice(0,8)};
      const strings=(value:unknown):string[]=>typeof value==='string'?[value]:Array.isArray(value)?value.flatMap(strings)
        :value&&typeof value==='object'?Object.values(value).flatMap(strings):[];
      assetRightsReference=(authority?.entries??[]).filter(entry=>entry.field==='creative_paid_ads_authorization')
        .flatMap(entry=>[...entry.supersededPendingEvidence,...entry.conflictingEvidence]).flatMap(row=>{
          const text=strings(row.value).map(item=>item.trim()).filter(Boolean).join(' | ').replace(/\s+/g,' ');
          return text?[{outputType:row.outputType,sourcePath:row.sourcePath,text:text.length>600?`${text.slice(0,599)}…`:text}]:[];
        }).slice(0,6);
      const details=row.latestRunError?.details??{};
      const priorCode=details?.adsValidation?.reasonCode??details?.reasonCode??details?.formalWorkflowFailure?.code??null;
      const priorFields=Array.isArray(details?.adsValidation?.normalizedFields)?details.adsValidation.normalizedFields:[];
      const resolvedFields=new Set(authority?.entries.filter(entry=>entry.state==='RESOLVED_BY_HUMAN').map(entry=>entry.field)??[]);
      const resolvedMissingRecovery=priorCode==='RESOLVED_FIELD_REPORTED_MISSING'&&priorFields.length>0
        &&priorFields.every((field:unknown)=>typeof field==='string'&&resolvedFields.has(field as any));
      authorizedBlockedRecoveryReady=Boolean(row.status==='BLOCKED'
        &&row.metadata?.adsHumanInputResolutionEvidence?.authorizationStatus==='AUTHORIZED'
        &&authority&&!authority.conflictFields.length&&!authority.unresolvedRequestedFields.length&&!authority.outOfScopeFields.length
        &&(['HUMAN_INPUT_CONFLICT','ADS_HUMAN_INPUT_UPSTREAM_CONFLICT'].includes(priorCode)||resolvedMissingRecovery));
    }
    if(row.assignedAgentId==='ads-specialist'&&row.status==='BLOCKED'&&row.latestRunId){
      const latestUsage=(await this.#database.query<{record:unknown}>(
        "SELECT record FROM provider_usage_records WHERE record->>'taskId'=$1 ORDER BY occurred_at DESC NULLS LAST,call_key DESC LIMIT 1",[id])).rows[0]?.record;
      const runArtifacts=(await this.#database.query<{has_output:boolean;has_approval:boolean}>(`SELECT
        EXISTS(SELECT 1 FROM agent_outputs WHERE agent_run_id=$1) AS has_output,
        EXISTS(SELECT 1 FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id
          WHERE a.subject_type='AGENT_OUTPUT' AND o.agent_run_id=$1) AS has_approval`,[row.latestRunId])).rows[0];
      adsTimeoutRecovery=adsTimeoutRecoveryEvidence({taskId:id,assignedAgentId:row.assignedAgentId,
        taskStatus:row.status,stageStatus:row.stageStatus,upstreamApproved:blockers.length===0,sourceRunId:row.latestRunId,
        sourceRunStartedAt:row.latestRunStartedAt,sourceRunFinishedAt:row.latestRunFinishedAt,
        latestRunStatus:row.latestRunStatus,latestRunError:row.latestRunError,latestRunHasOutput:Boolean(runArtifacts?.has_output),
        latestRunHasApproval:Boolean(runArtifacts?.has_approval),latestUsageRecord:latestUsage});
    }
    const requiresRealResumeAuthorization=Boolean(missing?.resolved===true
      &&(row.metadata?.missingInputResumeAwaitingAuthorization===true||authorizedBlockedRecoveryReady)
      ||row.status==='BLOCKED'&&adsTimeoutRecovery);
    const canRun=providerReady&&validRevision&&row.status==='READY'&&row.stageStatus==='READY'&&blockers.length===0&&!missingInputUnresolved&&!requiresRealResumeAuthorization&&['marketing-manager','brand-ambassador','ads-specialist'].includes(row.assignedAgentId);
    let formalWorkflowRetry:null|Awaited<ReturnType<FormalWorkflowTaskRetryService["inspect"]>>=null;
    if(row.status==='BLOCKED'&&!authorizedBlockedRecoveryReady&&!adsTimeoutRecovery){
      try{formalWorkflowRetry=await new FormalWorkflowTaskRetryService(this.#database,this.#agentExecutor,this.#now).inspect(id);}
      catch(error){if(!(error instanceof FormalWorkflowTaskRetryError))throw error;}
    }
    const latestRunFailure=adsTimeoutRecovery?.latestFailure
      ??safePersistedFormalWorkflowFailure(row.latestRunError?.details?.formalWorkflowFailure);
    const latestAdsValidationFailure=safePersistedAdsValidationFailure(row.latestRunError?.details);
    return {id:row.id,title:row.title,status:row.status==='READY'&&row.metadata?.revision?.state==='REVISION_REQUESTED'?'REVISION_REQUESTED':row.status==='CANCELLED'&&row.metadata?.workflowDecision==='REJECTED'?'REJECTED':row.status,revision:row.metadata?.revision??null,priority:row.priority,createdAt:row.createdAt,updatedAt:row.updatedAt,assignedAgentId:row.assignedAgentId,campaignId:row.campaignId,campaignName:row.campaignName,
      upstream,blockers,stageStatus:row.stageStatus,missingInputRequest:missing??null,requiresRealResumeAuthorization,
      authorizedBlockedRecoveryReady,inputAuthorityFailure,assetRightsReference,adsTimeoutRecovery,latestRunFailure,latestAdsValidationFailure,canRun,formalWorkflowRetry,
      selectedAssetReference:row.input?.confirmedTaskFacts?.selectedAdvertisingAsset?.reference??null};
  }

  async runTask(id:string,input:unknown) {
    z.object({confirmed:z.literal(true)}).strict().parse(input);
    const task=await this.task(id);
    if(!task.canRun)throw new Error('Task prerequisites are not ready.');
    if(!this.#agentExecutor)throw new Error('Runtime unavailable.');
    if(this.#runningTasks.has(id))throw new Error('Task execution already requested.');
    this.#runningTasks.add(id);
    try{return await this.#agentExecutor.execute(task.assignedAgentId,id);}finally{this.#runningTasks.delete(id);}
  }

  async retryFormalWorkflowTask(input:unknown,humanId:string) {
    return new FormalWorkflowTaskRetryService(this.#database,this.#agentExecutor,this.#now).retry(input,humanId);
  }

  async tasks(status?: string) {
    const allowed = new Set(["TODO", "READY", "IN_PROGRESS", "BLOCKED", "AWAITING_APPROVAL", "COMPLETED", "CANCELLED"]);
    const filter = status && allowed.has(status) ? status : null;
    return (await this.#database.query<JsonMap>(
      `SELECT tasks.id, tasks.title, CASE WHEN tasks.status='READY' AND tasks.metadata->'revision'->>'state'='REVISION_REQUESTED' THEN 'REVISION_REQUESTED' ELSE tasks.status END AS status, tasks.priority, tasks.assigned_agent_id AS "assignedAgentId",
              tasks.metadata->'missingInputRequest' AS "missingInputRequest",
              agent_registry.display_name AS "agentName", tasks.campaign_id AS "campaignId", campaigns.name AS "campaignName",
              campaign_stages.name AS "stageName", tasks.due_at::text AS "dueAt", tasks.updated_at::text AS "updatedAt"
              ,(SELECT approvals.status FROM approvals JOIN agent_outputs ON agent_outputs.id = approvals.subject_id
                WHERE approvals.subject_type = 'AGENT_OUTPUT' AND agent_outputs.task_id = tasks.id
                ORDER BY approvals.requested_at DESC LIMIT 1) AS "approvalStatus"
       FROM tasks JOIN campaigns ON campaigns.id = tasks.campaign_id
       LEFT JOIN campaign_stages ON campaign_stages.id = tasks.campaign_stage_id
       LEFT JOIN agent_registry ON agent_registry.agent_id = tasks.assigned_agent_id
       WHERE ($1::text IS NULL OR tasks.status = $1) AND COALESCE(campaigns.metadata->>'cleanupArchived','false')<>'true'
       ORDER BY CASE tasks.priority WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'NORMAL' THEN 3 ELSE 4 END, tasks.updated_at DESC`, [filter])).rows;
  }

  async approvals() {
    return (await this.#database.query<JsonMap>(
      `SELECT approvals.id, approvals.subject_id AS "subjectId", approvals.subject_type AS "subjectType", approvals.status, approvals.requested_at::text AS "requestedAt",
              approvals.decided_at::text AS "decidedAt", approvals.decision_note AS "decisionNote",
              campaigns.id AS "campaignId", campaigns.name AS "campaignName", agent_outputs.id AS "outputId",
              agent_outputs.output_type AS "outputType", agent_outputs.summary, agent_outputs.payload,
              tasks.id AS "taskId", tasks.title AS "taskTitle", agent_registry.display_name AS "agentName",
              agent_outputs.agent_id AS "agentId",
              (SELECT count(*)::int FROM agent_outputs v JOIN agent_runs vr ON vr.id=v.agent_run_id WHERE v.task_id=agent_outputs.task_id
                AND v.output_type=agent_outputs.output_type AND vr.attempt<=output_run.attempt) AS "versionNumber",
              COALESCE((SELECT jsonb_agg(jsonb_build_object('outputId',v.id,'outputType',v.output_type,
                'payload',v.payload,'summary',v.summary,'createdAt',v.created_at) ORDER BY vr.attempt,v.created_at,v.id)
                FROM agent_outputs v JOIN agent_runs vr ON vr.id=v.agent_run_id WHERE v.task_id=agent_outputs.task_id AND v.output_type=agent_outputs.output_type
                AND vr.attempt<output_run.attempt), '[]'::jsonb) AS "previousVersions"
       FROM approvals LEFT JOIN campaigns ON campaigns.id = approvals.campaign_id
       LEFT JOIN agent_outputs ON approvals.subject_type = 'AGENT_OUTPUT' AND agent_outputs.id = approvals.subject_id
       LEFT JOIN agent_runs output_run ON output_run.id=agent_outputs.agent_run_id
       LEFT JOIN tasks ON tasks.id = agent_outputs.task_id
       LEFT JOIN agent_registry ON agent_registry.agent_id = agent_outputs.agent_id
       WHERE COALESCE(campaigns.metadata->>'cleanupArchived','false')<>'true'
       ORDER BY CASE approvals.status WHEN 'PENDING' THEN 1 ELSE 2 END, approvals.requested_at DESC`)).rows;
  }

  async decideApproval(id: string, input: unknown) {
    const approval=await this.#database.query<{campaignId:string}>("SELECT campaign_id AS \"campaignId\" FROM approvals WHERE id=$1",[id]);
    if(!approval.rows[0]) throw new DashboardNotFoundError("Approval not found.");
    await this.assertVisibleCampaign(approval.rows[0].campaignId);
    const decision = ApprovalDecisionSchema.parse(input);
    const engineDecision = decision.action === "APPROVE" ? "APPROVED" : decision.action==='REQUEST_REVISION'?'REQUEST_REVISION':"REJECTED";
    const prefix = decision.action === "REQUEST_REVISION" ? "Revision requested" : decision.action === "REJECT" ? "Rejected" : "Approved";
    const note = decision.action==='REQUEST_REVISION'?decision.note:decision.note ? `${prefix}: ${decision.note}` : prefix;
    return new WorkflowEngineV1(this.#database, { now: this.#now }).decideApproval(id, engineDecision, "dashboard-human-reviewer", note);
  }

  async companyBrain() {
    const active = await resolveAuthoritativeActiveCompanyBrain(this.#database);
    if (!active) return null;
    const activeContent = CompanyBrainContentV1Schema.parse(active.content);
    const entries = await this.#database.query<JsonMap>(
      `SELECT entry_key AS "entryKey", category, title, content, tags FROM company_brain_entries
       WHERE company_brain_id = $1 ORDER BY category, title`, [active.companyId]);
    return {
      id: active.companyId,
      displayName: activeContent.identity.name,
      defaultLocale: active.defaultLocale,
      defaultTimezone: active.defaultTimezone,
      updatedAt: new Date(active.updatedAt).toISOString(),
      versionId: active.versionId,
      versionNumber: active.versionNumber,
      versionStatus: "ACTIVE",
      content: active.content,
      activatedAt: new Date(active.activatedAt).toISOString(),
      bindingSource: active.source,
      entries: entries.rows,
    };
  }

  async employee(id: string) {
    const employee = (await this.employees()).find((item) => item.agentId === id);
    if (!employee) throw new DashboardNotFoundError("AI employee not found.");
    const accounting=await this.providerUsage();
    const agentUsage=accounting.perAgentUsage.find(row=>row.agentId===id)??{agentId:id,totalTokens:0,costUsd:0};
    // Reading this employee's persisted work does not require current execution
    // readiness. Disconnection or an unconfigured Sales channel must not hide it.
    const [tasks, outputs, runs] = await Promise.all([
      this.#database.query<JsonMap>(`SELECT tasks.id, tasks.title, tasks.status, campaigns.name AS "campaignName",
        tasks.updated_at::text AS "updatedAt" FROM tasks JOIN campaigns ON campaigns.id = tasks.campaign_id
        WHERE tasks.assigned_agent_id = $1 AND COALESCE(campaigns.metadata->>'cleanupArchived','false')<>'true' ORDER BY tasks.updated_at DESC`, [id]),
      this.#database.query<JsonMap>(`SELECT agent_outputs.id, agent_outputs.output_type AS "outputType", agent_outputs.summary, agent_outputs.payload,
        campaigns.name AS "campaignName", agent_outputs.created_at::text AS "createdAt" FROM agent_outputs
        JOIN campaigns ON campaigns.id = agent_outputs.campaign_id WHERE agent_outputs.agent_id = $1 AND COALESCE(campaigns.metadata->>'cleanupArchived','false')<>'true'
        ORDER BY agent_outputs.created_at DESC`, [id]),
      this.#database.query<JsonMap>(`SELECT agent_runs.id, agent_runs.status, agent_runs.attempt,
        agent_runs.created_at::text AS "createdAt", agent_runs.finished_at::text AS "finishedAt", agent_runs.metadata,
        agent_run_context_traces.provider_key AS "providerKey", agent_run_context_traces.model_key AS "modelKey",
        agent_run_context_traces.agent_package_version AS "packageVersion",
        agent_run_context_traces.company_brain_version_number AS "brainVersion"
        FROM agent_runs LEFT JOIN agent_run_context_traces ON agent_run_context_traces.agent_run_id = agent_runs.id
        JOIN campaigns ON campaigns.id=agent_runs.campaign_id
        WHERE agent_runs.agent_id = $1 AND COALESCE(campaigns.metadata->>'cleanupArchived','false')<>'true' ORDER BY agent_runs.created_at DESC`, [id]),
    ]);
    return { employee, tasks: tasks.rows, outputs: outputs.rows, runs: runs.rows,agentUsage,usageSource:accounting.sourceOfTruth };
  }

  async adsCenter() {
    const [data, capabilities] = await Promise.all([
      this.employee("ads-specialist"),
      loadAdsCapabilityWrapper(),
    ]);
    return {
      ...data,
      capabilities: capabilities.manifest.capabilities,
      publicTools: capabilities.publicToolAllowlist.allowed,
      // Dashboard-layer runtime state, not the Ads package manifest (that describes the
      // package, not this installation). READ comes from /api/meta/connection in the
      // browser; the server reports only whether controlled write is configured.
      metaExecution: {
        readSource: "/api/meta/connection" as const,
        controlledWrite: "NOT_CONFIGURED" as "CONFIGURED" | "NOT_CONFIGURED",
        launch: "NOT_OPEN" as const,
      },
    };
  }

  async saveAskCommand(input: unknown) {
    if(input&&typeof input==="object"&&"campaignId" in input&&input.campaignId) await this.assertVisibleCampaign(String(input.campaignId));
    if(input&&typeof input==="object"&&"conversationId" in input&&input.conversationId) {
      const row=await this.#database.query<{campaignId:string|null}>("SELECT campaign_id AS \"campaignId\" FROM conversations WHERE id=$1",[input.conversationId]);
      if(row.rows[0]?.campaignId) await this.assertVisibleCampaign(row.rows[0].campaignId);
    }
    return new AiTeamOrchestratorService(this.#database, this.#agentExecutor, this.#now, undefined, this.#individualDiscussion).ask(input as never);
  }

  async assertVisibleCampaign(id:string) {
    const row=await this.#database.query("SELECT id FROM campaigns WHERE id=$1 AND COALESCE(metadata->>'cleanupArchived','false')<>'true'",[id]);
    if(!row.rowCount) throw new DashboardNotFoundError("Campaign not found or quarantined. Restore Development Test data in Settings before continuing.");
  }

  async conversation(id: string) {
    const row=await this.#database.query<{campaignId:string|null}>("SELECT campaign_id AS \"campaignId\" FROM conversations WHERE id=$1",[id]);
    if(row.rows[0]?.campaignId) await this.assertVisibleCampaign(row.rows[0].campaignId);
    const result = await new AiTeamOrchestratorService(this.#database, this.#agentExecutor, this.#now, undefined, this.#individualDiscussion).conversation(id);
    if (!result) throw new DashboardNotFoundError("Conversation not found.");
    return { ...result, advisorySessions: await new OwnerStrategyChatDeliveryService(this.#database, this.#now).listConversation(id) };
  }

  async analytics() {
    return new OwnerAnalyticsService(this.#database).snapshot();
  }

  async latestConversation(conversationType: "AI_TEAM" | "EMPLOYEE_WORKSPACE", workspaceAgentId: string | null) {
    const result = await new AiTeamOrchestratorService(this.#database, this.#agentExecutor, this.#now, undefined, this.#individualDiscussion)
      .latestConversation(conversationType, workspaceAgentId);
    if (!result) return null;
    const conversation = result as Record<string, unknown>;
    if (conversation.campaignId) await this.assertVisibleCampaign(String(conversation.campaignId));
    return { ...conversation, advisorySessions: await new OwnerStrategyChatDeliveryService(this.#database, this.#now).listConversation(String(conversation.id)) };
  }

  async closeConversation(id: string) {
    const result = await new AiTeamOrchestratorService(this.#database, this.#agentExecutor, this.#now, undefined, this.#individualDiscussion)
      .closeConversation(id);
    if (!result) throw new DashboardNotFoundError("Conversation not found.");
    return { ...result, advisorySessions: await new OwnerStrategyChatDeliveryService(this.#database, this.#now).listConversation(id) };
  }

  async changeConversationParticipants(id: string, input: unknown) {
    const result = await new AiTeamOrchestratorService(this.#database, this.#agentExecutor, this.#now, undefined, this.#individualDiscussion)
      .changeParticipants(id, input);
    if (!result) throw new DashboardNotFoundError("Conversation not found.");
    return { ...result, advisorySessions: await new OwnerStrategyChatDeliveryService(this.#database, this.#now).listConversation(id) };
  }

  async advisorySession(id:string) {
    const value=await new OwnerStrategyChatDeliveryService(this.#database,this.#now).view(id);
    if(!value) throw new DashboardNotFoundError("Owner Strategy Session not found.");
    return value;
  }

  async retryAdvisorySession(id:string,input:unknown) {
    const value=z.object({confirm:z.literal(true),possiblePriorCostAcknowledged:z.literal(true)}).strict().parse(input);
    await new OwnerStrategyWorkerRepository(this.#database).requestHumanRetry({
      sessionId:id,
      authorizedBy:"dashboard-owner",
      possiblePriorCostAcknowledged:value.possiblePriorCostAcknowledged,
    },this.#now());
    return this.advisorySession(id);
  }
}

export class DashboardNotFoundError extends Error {}
