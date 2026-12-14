import type { IncomingMessage, ServerResponse } from "node:http";

import type { ApplicationDatabase } from "../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { StudentPersonalizationService } from "../../core/working-preferences/student-personalization.service.js";
import { OPENAI_SALES_RUNTIME_MODEL } from "../../core/provider-connection/openai-model-routing.js";
import { OwnerActiveBrainWhatsAppSalesPort } from "../sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import type { SalesProductionChannelPort } from "../sales-consultant/production-channel-port.js";
import type { WhatsAppDashboardChannelService } from "./dashboard-channel.service.js";
import { OwnerWhatsAppRuntime } from "./owner-runtime.js";
import type { OwnerChannelVault } from "./owner-channel-vault.js";
import type { WhatsAppHttpTransport } from "./cloud-api-client.js";
import { prepareOwnerDelivery } from "./owner-delivery-composition.js";
import { ownerAiReplyNeedsApproval } from "./owner-ai-auto-policy.js";
import { OwnerAiDailyBudgetLedger } from "./owner-ai-daily-budget.js";
import { GraphOwnerMetaOwnershipVerifier, OwnerChannelBindingService, type OwnerMetaOwnershipVerifier } from "./owner-binding.js";
import { markWebhookRejection } from "./webhook-rejection.js";

const receiveOnlySalesGuard: SalesProductionChannelPort = {
  async processInboundCustomerMessage() { throw new Error("RECEIVE_ONLY_SALES_FORBIDDEN"); },
  async inspectCurrentOwnership() { throw new Error("RECEIVE_ONLY_SALES_FORBIDDEN"); },
  // Taking control is an ownership-only safety action and never calls a
  // Provider or transport. Resume AI remains denied until a later approved
  // phase installs a real Sales preparation policy.
  async requestHumanTakeover(input) { return { authorized: Boolean(input.actorReference.trim() && input.reason.trim()), reasonCode: null }; },
  async requestReturnToAi() { return { authorized: false, reasonCode: "RECEIVE_ONLY_SALES_FORBIDDEN" }; },
};

const controlledHumanSalesGuard: SalesProductionChannelPort = {
  async processInboundCustomerMessage() { throw new Error("CONTROLLED_HUMAN_AI_FORBIDDEN"); },
  async inspectCurrentOwnership() { throw new Error("CONTROLLED_HUMAN_AI_FORBIDDEN"); },
  async requestHumanTakeover(input) {
    return { authorized: Boolean(input.actorReference.trim() && input.reason.trim()), reasonCode: null };
  },
  async requestReturnToAi(input) {
    return { authorized: Boolean(input.actorReference.trim() && input.reason.trim()), reasonCode: null };
  },
};

function exactRecipientSalesPort(delegate: SalesProductionChannelPort, allowedRecipientWaId: string): SalesProductionChannelPort {
  const scoped: SalesProductionChannelPort = {
    async processInboundCustomerMessage(input) {
      if (input.externalContactId !== allowedRecipientWaId) {
        return { outcome: "NO_REPLY", providerCallCount: 0, groundedOutboundReply: null, handoff: null };
      }
      return delegate.processInboundCustomerMessage(input);
    },
    inspectCurrentOwnership: input => delegate.inspectCurrentOwnership(input),
    requestHumanTakeover: input => delegate.requestHumanTakeover(input),
    requestReturnToAi: input => delegate.requestReturnToAi(input),
  };
  if (delegate.resolveHumanHandoff) {
    scoped.resolveHumanHandoff = input => delegate.resolveHumanHandoff!(input);
  }
  return scoped;
}

type Binding = { companyId: string; metaAppId: string; businessAccountId: string; wabaId: string;
  phoneNumberId: string; webhookPublicUrl: string; state: string; transportMode: string };
type ActiveScope = { companyId: string; workspaceId: string; versionId: string };

export class OwnerReceiveOnlyWhatsAppManager {
  #runtime: OwnerWhatsAppRuntime | undefined;
  #admissionOpen = false;
  readonly dailyBudget: OwnerAiDailyBudgetLedger;
  constructor(readonly database: ApplicationDatabase, readonly vault: OwnerChannelVault,
    readonly channelTransport?: WhatsAppHttpTransport,
    readonly environment: NodeJS.ProcessEnv = process.env,
    readonly injectedSalesPort?: SalesProductionChannelPort,
    dailyBudget?: OwnerAiDailyBudgetLedger,
    readonly bindingVerifier: OwnerMetaOwnershipVerifier = new GraphOwnerMetaOwnershipVerifier()) {
    this.dailyBudget = dailyBudget ?? new OwnerAiDailyBudgetLedger(`${vault.recordPath}.ai-budget.json`);
  }

  channel(): WhatsAppDashboardChannelService | undefined { return this.#runtime?.channel; }

  async saveCredentials(raw: unknown, options: { keepExistingConnectionId?: boolean } = {}): Promise<void> {
    if (this.#runtime) throw new Error("OWNER_CHANNEL_ACTIVE_CONFIGURATION_IMMUTABLE");
    await this.vault.save(raw, options);
  }

  async rotateAccessToken(raw: unknown): Promise<void> {
    if (this.#runtime) throw new Error("OWNER_CHANNEL_ACTIVE_CONFIGURATION_IMMUTABLE");
    await this.vault.rotateAccessToken(raw);
  }

  async createOwnerBinding() {
    if (this.#runtime) throw new Error("OWNER_CHANNEL_BINDING_REQUIRES_OFF");
    return new OwnerChannelBindingService(this.database, this.vault, this.bindingVerifier).bind();
  }

  async #assertScope(connectionId: string, expected: Omit<Binding, "companyId" | "state" | "transportMode">): Promise<{ binding: Binding; brain: ActiveScope }> {
    const row = (await this.database.query<Binding>(`SELECT company_id AS "companyId",meta_app_id AS "metaAppId",
      business_account_id AS "businessAccountId",waba_id AS "wabaId",phone_number_id AS "phoneNumberId",
      webhook_public_url AS "webhookPublicUrl",state,transport_mode AS "transportMode"
      FROM whatsapp_channel_connections WHERE id=$1`, [connectionId])).rows[0];
    if (!row || row.state !== "CONNECTED" || !["PURE_CLOUD", "COEXISTENCE"].includes(row.transportMode)
      || row.metaAppId !== expected.metaAppId || row.businessAccountId !== expected.businessAccountId
      || row.wabaId !== expected.wabaId || row.phoneNumberId !== expected.phoneNumberId
      || row.webhookPublicUrl !== expected.webhookPublicUrl) throw new Error("OWNER_CHANNEL_BINDING_MISMATCH");
    const brain = await resolveAuthoritativeActiveCompanyBrain(this.database, { includeContent: false });
    if (!brain?.workspaceId || brain.companyId !== row.companyId) throw new Error("OWNER_CHANNEL_BRAIN_BINDING_MISMATCH");
    return { binding: row, brain: { companyId: brain.companyId, workspaceId: brain.workspaceId, versionId: brain.versionId } };
  }

  /** Inspect a configured Vault without starting a runtime. A newly saved
   * OFF record is allowed to be UNBOUND until the Owner runs the separate
   * ownership-verification action. Existing rows must match exactly, with one
   * exception (W6): a record re-saved for a new domain keeps its Connection ID,
   * so until step 2 its binding row still holds the old webhook URL. When the
   * record is OFF and everything else is identical (company of the ACTIVE Brain,
   * App, Business, WABA, phone, CONNECTED, PURE_CLOUD) it is REBIND_REQUIRED:
   * nothing runs, step 3 still fails, and step 2 re-verifies Meta ownership
   * before it updates the URL (owner-binding.ts RECONFIGURED). */
  async inspectConfiguredBinding(): Promise<"UNBOUND" | "BOUND" | "REBIND_REQUIRED"> {
    const loaded = await this.vault.configuration();
    const row = (await this.database.query<Binding>(`SELECT company_id AS "companyId",meta_app_id AS "metaAppId",
      business_account_id AS "businessAccountId",waba_id AS "wabaId",phone_number_id AS "phoneNumberId",
      webhook_public_url AS "webhookPublicUrl",state,transport_mode AS "transportMode"
      FROM whatsapp_channel_connections WHERE id=$1`, [loaded.connectionId])).rows[0];
    if (!row) return "UNBOUND";
    if (loaded.state === "OFF" && row.webhookPublicUrl !== loaded.config.webhookPublicUrl
      && row.state === "CONNECTED" && row.transportMode === "PURE_CLOUD"
      && row.metaAppId === loaded.config.metaAppId && row.businessAccountId === loaded.config.businessAccountId
      && row.wabaId === loaded.config.wabaId && row.phoneNumberId === loaded.config.phoneNumberId) {
      const brain = await resolveAuthoritativeActiveCompanyBrain(this.database, { includeContent: false });
      if (brain?.workspaceId && brain.companyId === row.companyId) return "REBIND_REQUIRED";
    }
    await this.#assertScope(loaded.connectionId, loaded.config);
    return "BOUND";
  }

  async initialize(): Promise<void> {
    const status = await this.vault.status();
    // A restart keeps the saved reply rule (for example Human Approval or OFF).
    if (["RECEIVE_ONLY", "CONTROLLED_HUMAN", "CONTROLLED_AI", "ALL_AI"].includes(status.state)) await this.#start(false);
  }

  /** resetReplyPolicy: only when the Owner switches AI on from a non-AI mode is the
   * reply rule set to AI Auto. A restart, or Controlled AI -> All AI, keeps the
   * saved rule, which can only be the same or stricter. */
  async #start(resetReplyPolicy: boolean): Promise<void> {
    if (this.#runtime) return;
    const loaded = await this.vault.configuration();
    if (loaded.state === "OFF") throw new Error("OWNER_CHANNEL_NOT_ENABLED");
    const controlledHuman = loaded.state === "CONTROLLED_HUMAN";
    const controlledAi = loaded.state === "CONTROLLED_AI";
    const allAi = loaded.state === "ALL_AI";
    const anyAi = controlledAi || allAi;
    if ((controlledHuman || controlledAi) && !loaded.allowedRecipientWaId) throw new Error("OWNER_CHANNEL_RECIPIENT_REQUIRED");
    const { binding, brain } = await this.#assertScope(loaded.connectionId, loaded.config);
    const scopeCheck = async () => { await this.#assertScope(loaded.connectionId, loaded.config); };
    let runtime: OwnerWhatsAppRuntime;
    if (anyAi) {
      await this.dailyBudget.recover();
      if (!this.environment.AI_PROVIDER_API_KEY?.trim()) throw new Error("OWNER_CHANNEL_OPENAI_VAULT_NOT_CONNECTED");
      if (await new StudentPersonalizationService(this.database).model("sales-consultant") !== OPENAI_SALES_RUNTIME_MODEL
        || OPENAI_SALES_RUNTIME_MODEL !== "gpt-6-luna") throw new Error("OWNER_CHANNEL_SALES_MODEL_MISMATCH");
      const exactRecipient = loaded.allowedRecipientWaId;
      const delegate = this.injectedSalesPort ?? new OwnerActiveBrainWhatsAppSalesPort(
        this.database,binding.companyId,this.environment,this.dailyBudget);
      const audienceAllows = (recipient: string) => allAi || recipient === exactRecipient;
      runtime = await prepareOwnerDelivery({
        database: this.database,
        config: loaded.config,
        connectionId: loaded.connectionId,
        ownerCompanyId: binding.companyId,
        ownerWorkspaceId: brain.workspaceId,
        brainVersionId: brain.versionId,
        environment: this.environment,
        salesPort: controlledAi ? exactRecipientSalesPort(delegate, exactRecipient!) : delegate,
        aiPreparationEnabled: () => this.#admissionOpen && this.dailyBudget.admitted(),
        outboundEnabled: () => this.#admissionOpen && this.dailyBudget.admitted(),
        recipientAllowed: recipient => this.#admissionOpen && this.dailyBudget.admitted() && audienceAllows(recipient),
        // The daily AI budget stops AI preparation and AI dispatch only. An Owner
        // Human send costs no AI spend, so it keeps the same audience check but
        // stays available while the AI budget gate is STOPPED.
        humanOutboundEnabled: () => this.#admissionOpen,
        humanRecipientAllowed: recipient => this.#admissionOpen && audienceAllows(recipient),
        approvalGuard: ownerAiReplyNeedsApproval,
        ...(this.channelTransport ? { transport: this.channelTransport } : {}),
      });
      if (resetReplyPolicy) {
        const actor = { authenticated: true as const, reference: "owner-controlled-ai-enable", companyId: binding.companyId };
        const current = await runtime.core.replyPolicy!.view(actor);
        if (current.mode !== "AI_AUTO" || current.rules.length !== 0) {
          await runtime.core.replyPolicy!.configure({ expectedRevision: current.revision, mode: "AI_AUTO", rules: [] }, actor);
        }
      }
    } else {
      runtime = new OwnerWhatsAppRuntime(this.database, loaded.config, binding.companyId, loaded.connectionId,
        controlledHuman ? controlledHumanSalesGuard : receiveOnlySalesGuard, {
          receiveOnly: true,
          controlledHuman,
          outboundEnabled: () => this.#admissionOpen && controlledHuman,
          recipientAllowed: recipient => this.#admissionOpen && controlledHuman && recipient === loaded.allowedRecipientWaId,
          receiveOnlyScopeCheck: scopeCheck,
          ...(controlledHuman
            ? this.channelTransport ? { transport: this.channelTransport } : {}
            : { transport: async () => { throw new Error("RECEIVE_ONLY_NETWORK_FORBIDDEN"); } }),
        });
    }
    this.#admissionOpen = true;
    try { await runtime.start(); }
    catch (error) {
      this.#admissionOpen = false;
      await runtime.stop().catch(() => undefined);
      throw error;
    }
    this.#runtime = runtime;
  }

  async enableReceiveOnly(): Promise<void> {
    await this.#activate("RECEIVE_ONLY");
  }

  async enableControlledHuman(allowedRecipientWaId: string): Promise<void> {
    await this.#activate("CONTROLLED_HUMAN", allowedRecipientWaId);
  }

  async enableControlledAi(allowedRecipientWaId: string): Promise<void> {
    await this.#activate("CONTROLLED_AI", allowedRecipientWaId);
  }

  async enableAllCustomersAi(): Promise<void> {
    const loaded = await this.vault.configuration();
    if (loaded.state !== "CONTROLLED_AI" || !loaded.allowedRecipientWaId) {
      throw new Error("OWNER_CHANNEL_ALL_REQUIRES_CONTROLLED_AI_UAT");
    }
    await this.#activate("ALL_AI");
  }

  async #activate(state: "RECEIVE_ONLY" | "CONTROLLED_HUMAN" | "CONTROLLED_AI" | "ALL_AI", allowedRecipientWaId?: string): Promise<void> {
    const loaded = await this.vault.configuration();
    // Once controlled AI is active, only the dedicated Emergency OFF path may
    // tear it down. This prevents a mode switch from making a previously queued
    // AI intent eligible under a different worker composition.
    if (["CONTROLLED_AI", "ALL_AI"].includes(loaded.state) && !(loaded.state === "CONTROLLED_AI" && state === "ALL_AI")) {
      throw new Error("OWNER_CHANNEL_AI_MODE_DISABLE_FIRST");
    }
    await this.#assertScope(loaded.connectionId, loaded.config);
    this.#admissionOpen = false;
    const runtime = this.#runtime;
    this.#runtime = undefined;
    await runtime?.stop();
    const enteringAi = ["CONTROLLED_AI", "ALL_AI"].includes(state) && !["CONTROLLED_AI", "ALL_AI"].includes(loaded.state);
    await this.vault.setState(state, allowedRecipientWaId);
    try { await this.#start(enteringAi); }
    catch (error) { await this.vault.setState("OFF"); throw error; }
  }

  async disable(): Promise<void> {
    this.#admissionOpen = false;
    const runtime = this.#runtime;
    this.#runtime = undefined;
    let failure: unknown;
    try {
      if (runtime?.core.replyPolicy) {
        const actor = { authenticated: true as const, reference: "owner-emergency-off", companyId: runtime.companyId };
        const current = await runtime.core.replyPolicy.view(actor);
        if (current.mode !== "OFF") {
          await runtime.core.replyPolicy.configure({ expectedRevision: current.revision, mode: "OFF", rules: [] }, actor);
        }
      }
    } catch (error) { failure = error; }
    try { await runtime?.stop(); } catch (error) { failure ??= error; }
    try { if ((await this.vault.status()).configured) await this.vault.setState("OFF"); }
    catch (error) { failure ??= error; }
    if (failure) throw failure;
  }

  async handleWebhook(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const runtime = this.#runtime;
    if (!runtime) {
      markWebhookRejection(response, "PRODUCTION_CHANNEL_NOT_CONNECTED");
      response.writeHead(409, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ code: "PRODUCTION_CHANNEL_NOT_CONNECTED" }));
      return;
    }
    await runtime.webhook.handle(request, response);
  }

  async stop(): Promise<void> {
    this.#admissionOpen = false;
    const runtime = this.#runtime;
    this.#runtime = undefined;
    await runtime?.stop();
  }

  budgetStatus() { return this.dailyBudget.status(); }
  /** Student daily AI budget (USD 0.50-2.00); it can only lower the USD 2 hard cap. */
  setDailyAiBudget(limitUsd: number) { return this.dailyBudget.setDailyLimit(limitUsd); }
  recoverBudgetVerifiedNoHttp(input:{day:string;spentUsd:number}) { return this.dailyBudget.recoverVerifiedNoHttp(input); }
}
