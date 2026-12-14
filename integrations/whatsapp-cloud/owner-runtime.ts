import { setTimeout } from "node:timers/promises";
import type { ApplicationDatabase } from "../../database/database.js";
import { OwnerWhatsAppSalesPort } from "../sales-consultant/owner-whatsapp-sales-port.js";
import type { SalesProductionChannelPort } from "../sales-consultant/production-channel-port.js";
import { loadWhatsAppChannelConfiguration, whatsappSensitiveValues, type WhatsAppChannelConfiguration } from "./config.js";
import { WhatsAppChannelPersistence } from "./persistence.js";
import { WhatsAppProductionChannelCore } from "./channel-core.js";
import { WhatsAppDashboardChannelService } from "./dashboard-channel.service.js";
import { WhatsAppWebhookHandler } from "./webhook-handler.js";
import { WhatsAppOutboxWorker } from "./outbox-worker.js";
import { InjectedWhatsAppCloudApiClient, type WhatsAppHttpTransport } from "./cloud-api-client.js";
import { WhatsAppReplyPolicy, type BrainAuthority, type ReplyApprovalGuard } from './reply-policy.js';

export class OwnerWhatsAppRuntime {
  readonly persistence: WhatsAppChannelPersistence;
  readonly core: WhatsAppProductionChannelCore;
  readonly channel: WhatsAppDashboardChannelService;
  readonly webhook: WhatsAppWebhookHandler;
  readonly outbox: WhatsAppOutboxWorker;
  private controller?: AbortController;
  private loop?: Promise<void>;
  private running: Promise<void> | undefined;
  private readonly receiveOnlyScopeCheck: (() => Promise<void>) | undefined;
  private readonly controlledHuman: boolean;
  constructor(readonly database: ApplicationDatabase, readonly config: WhatsAppChannelConfiguration,
    readonly companyId: string, readonly connectionId: string, sales: SalesProductionChannelPort,
    options: { clock?: () => string; transport?: WhatsAppHttpTransport; outboundEnabled?: () => boolean; receiveOnly?: boolean;
      controlledHuman?: boolean;
      replyPolicy?: { aiPreparationEnabled:()=>boolean; brain?:BrainAuthority; approvalGuard?:ReplyApprovalGuard };
      recipientAllowed?: (recipient:string)=>boolean;
      // Optional separate gate for Dashboard Human sends (AI reply modes only).
      humanOutboundEnabled?: () => boolean;
      humanRecipientAllowed?: (recipient:string)=>boolean;
      receiveOnlyScopeCheck?: () => Promise<void> } = {}) {
    this.receiveOnlyScopeCheck = options.receiveOnlyScopeCheck;
    this.controlledHuman = options.controlledHuman === true;
    if (this.controlledHuman && options.receiveOnly !== true) throw new Error("CONTROLLED_HUMAN_RECEIVE_ONLY_REQUIRED");
    const outboundEnabled = options.receiveOnly && !this.controlledHuman ? () => false : options.outboundEnabled ?? (() => false);
    this.persistence = new WhatsAppChannelPersistence(database, { sensitiveValues: whatsappSensitiveValues(config),
      ...(options.clock ? { clock: options.clock } : {}) });
    if(options.receiveOnly && options.replyPolicy) throw new Error('RECEIVE_ONLY_REPLY_POLICY_FORBIDDEN');
    const policy=options.replyPolicy ? new WhatsAppReplyPolicy(this.persistence,companyId,connectionId,options.replyPolicy.aiPreparationEnabled,options.replyPolicy.brain,options.replyPolicy.approvalGuard) : undefined;
    const recipientAllowed = options.recipientAllowed ?? (() => false);
    if ((options.humanOutboundEnabled === undefined) !== (options.humanRecipientAllowed === undefined)) {
      throw new Error("OWNER_HUMAN_SEND_GATE_INCOMPLETE");
    }
    if (options.humanOutboundEnabled && (options.receiveOnly || !options.replyPolicy)) {
      throw new Error("OWNER_HUMAN_SEND_GATE_REQUIRES_REPLY_POLICY");
    }
    const humanGate = options.humanOutboundEnabled && options.humanRecipientAllowed
      ? { outboundEnabled: options.humanOutboundEnabled, recipientAllowed: options.humanRecipientAllowed } : undefined;
    this.core = new WhatsAppProductionChannelCore(this.persistence, sales, options.receiveOnly ?? false,policy,
      options.replyPolicy ? recipientAllowed : undefined);
    // The Dashboard service only performs Human sends, so it uses the Human gate.
    this.channel = new WhatsAppDashboardChannelService(this.core, companyId, connectionId,
      humanGate?.outboundEnabled ?? outboundEnabled, humanGate?.recipientAllowed ?? recipientAllowed, () => this.controlledHuman);
    this.outbox = new WhatsAppOutboxWorker(database, this.persistence, new InjectedWhatsAppCloudApiClient({
      graphApiVersion: config.graphApiVersion, phoneNumberId: config.phoneNumberId, accessToken: config.accessToken,
      transport: options.transport ?? ((url, init) => fetch(url, init)),
    }), `owner-whatsapp-${process.pid}`, connectionId, outboundEnabled,policy,recipientAllowed,humanGate);
    this.webhook = new WhatsAppWebhookHandler(config, this.persistence, {
      // The database, not this notification, is the durable queue. Polling after
      // restart picks up every unstarted CLAIMED event even if ACK was interrupted.
      persistBeforeAck: options.receiveOnly ?? false,
      enqueue: async ids => {
        if (this.core.receiveOnly) {
          await this.receiveOnlyScopeCheck?.();
          for (const id of ids) {
            const result = await this.core.process(id);
            if (result.status === "FAILED" || result.status === "DEAD_LETTER" || result.status === "DEFERRED") {
              throw new Error("RECEIVE_ONLY_PERSISTENCE_NOT_READY");
            }
          }
        } else if (this.controller && !this.controller.signal.aborted) await this.runOnce();
      },
    });
  }
  runOnce(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      if (this.core.receiveOnly) await this.receiveOnlyScopeCheck?.();
      const rows = (await this.database.query<{ id: string }>(
        `SELECT id FROM whatsapp_webhook_events WHERE phone_number_id=$1 AND waba_id=$2
         AND processing_status='CLAIMED' AND failure_code IS NULL ORDER BY claimed_at,id LIMIT 20`,
        [this.config.phoneNumberId, this.config.wabaId])).rows;
      for (const row of rows) await this.core.process(row.id);
      if (!this.core.receiveOnly || this.controlledHuman) await this.outbox.runOnce();
    })().finally(() => { this.running = undefined; });
    return this.running;
  }
  async start() {
    if (this.controller) return;
    // An interrupted reasoning turn is not automatically replayed into the
    // Frozen runtime. Inbound history survives; the operator sees FAILED.
    if (!this.core.receiveOnly || this.controlledHuman) {
    await this.database.query(
      `UPDATE whatsapp_webhook_events SET processing_status='FAILED',failure_code='SALES_PREPARATION_INTERRUPTED',updated_at=$3
       WHERE phone_number_id=$1 AND waba_id=$2 AND processing_status='CLAIMED' AND failure_code='SALES_PREPARING'`,
      [this.config.phoneNumberId, this.config.wabaId, this.persistence.now()]);
    // Only this channel's dispatches are reconciled; never reset unrelated work.
    await this.database.transaction(async tx => {
    await tx.query(
      `UPDATE whatsapp_outbound_dispatches d SET status='AMBIGUOUS',finished_at=$2,error_code='WORKER_RESTART'
       FROM whatsapp_outbound_intents i JOIN whatsapp_conversations c ON c.id=i.conversation_id
       WHERE d.outbound_intent_id=i.id AND c.connection_id=$1 AND d.status='STARTED' AND i.status='IN_FLIGHT'`,
      [this.connectionId, this.persistence.now()]);
    await tx.query(
      `UPDATE whatsapp_outbound_intents i SET status='AMBIGUOUS',last_error_code='WORKER_RESTART',updated_at=$2
       FROM whatsapp_conversations c WHERE c.id=i.conversation_id AND c.connection_id=$1 AND i.status='IN_FLIGHT'`,
      [this.connectionId, this.persistence.now()]);
    });
    }
    this.controller = new AbortController();
    const signal = this.controller.signal;
    this.loop = (async () => {
      while (!signal.aborted) {
        try { await this.runOnce(); } catch { /* Durable rows retained; no raw error logging or network retry. */ }
        await setTimeout(1000, undefined, { signal }).catch(() => undefined);
      }
    })();
  }
  async stop() {
    this.controller?.abort();
    await this.loop;
    await this.running;
  }
}

export async function createOwnerWhatsAppRuntime(database: ApplicationDatabase, environment: NodeJS.ProcessEnv): Promise<OwnerWhatsAppRuntime | undefined> {
  // Explicit Owner-only opt-in. Student runtime never calls this factory.
  // No credential discovery, auto-registration, connection upsert or hardcoded ID.
  if (environment.OWNER_WHATSAPP_RECEIVE_ENABLED !== "true") return undefined;
  const loaded = loadWhatsAppChannelConfiguration(environment);
  const config = loaded.config;
  const connectionId = environment.OWNER_WHATSAPP_CONNECTION_ID;
  if (!loaded.valid || !config || !connectionId) throw new Error("OWNER_WHATSAPP_CONFIGURATION_REQUIRED");
  if (config.webhookPublicUrl !== `${environment.PREVIEW_PUBLIC_ORIGIN}/webhooks/whatsapp`) throw new Error("OWNER_WHATSAPP_PUBLIC_URL_MISMATCH");
  const rows = (await database.query<{ companyId: string; metaAppId: string; wabaId: string; phoneNumberId: string;
    businessAccountId: string; webhookPublicUrl: string; state: string }>(
    `SELECT company_id AS "companyId",meta_app_id AS "metaAppId",waba_id AS "wabaId",phone_number_id AS "phoneNumberId",
     business_account_id AS "businessAccountId",webhook_public_url AS "webhookPublicUrl",state
     FROM whatsapp_channel_connections WHERE id=$1`, [connectionId])).rows;
  const row = rows[0];
  if (!row || row.state !== "CONNECTED" || row.metaAppId !== config.metaAppId || row.wabaId !== config.wabaId ||
      row.phoneNumberId !== config.phoneNumberId || row.businessAccountId !== config.businessAccountId || row.webhookPublicUrl !== config.webhookPublicUrl) {
    throw new Error("OWNER_WHATSAPP_BINDING_MISMATCH");
  }
  return new OwnerWhatsAppRuntime(database, config, row.companyId, connectionId,
    new OwnerWhatsAppSalesPort(database, row.companyId, environment));
  // No production outbound enable flag is consumed. It remains false even if
  // unrelated environment variables contain an older enabling value.
}
