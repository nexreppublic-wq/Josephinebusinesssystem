import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

import type { ApplicationDatabase } from "../../database/database.js";
import { MetaBoundaryError } from "../../integrations/meta-ads/errors.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OwnerMetaAdsVault, type OwnerMetaAdsStatus } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { currentStudentMetaAdsBinding } from "../../integrations/meta-ads/student-controlled-write-vault.js";
import type { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { OwnerChannelVault, type OwnerChannelVaultStatus } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { markWebhookRejection } from "../../integrations/whatsapp-cloud/webhook-rejection.js";

export type StudentChannelOperation = <T>(work: () => Promise<T>) => Promise<T>;
export type StudentChannelAvailability<T> = { status: T; unavailableCode: string | null };

const WABA_DOMAIN_CHANGED = "OWNER_CHANNEL_DOMAIN_CHANGED_RECONFIGURE_REQUIRED";
const WABA_RUNTIME_START_FAILED = "OWNER_CHANNEL_RUNTIME_START_FAILED_EMERGENCY_OFF_AVAILABLE";
const WABA_SUPPORT_REVIEW = "OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED";
const META_DOMAIN_CHANGED = "OWNER_META_ADS_DOMAIN_CHANGED_RECONFIGURE_REQUIRED";
const META_RECONFIGURE = "OWNER_META_ADS_RECONFIGURATION_REQUIRED";

function message(error: unknown): string { return error instanceof Error ? error.message : ""; }
function wabaFailure(error: unknown): string {
  const code = message(error);
  if (code === WABA_DOMAIN_CHANGED) return WABA_DOMAIN_CHANGED;
  if (code === WABA_RUNTIME_START_FAILED) return WABA_RUNTIME_START_FAILED;
  return WABA_SUPPORT_REVIEW;
}
function metaFailure(error: unknown): string {
  return message(error) === META_DOMAIN_CHANGED ? META_DOMAIN_CHANGED : META_RECONFIGURE;
}
// v2.3.3 (Owner decision 2026-11-07): a well-formed Meta READ record that does not decrypt for the current Workspace
// and Company (another Company is current) may be replaced by the Owner saving the setup again, as a new setup.
// A malformed record, an invalid key file or an unsafe directory stays locked for support review.
const META_NEW_SETUP_ALLOWED = new Set(["OWNER_META_ADS_VAULT_INTEGRITY_FAILED", "OWNER_META_ADS_BINDING_MISMATCH"]);
const metaNewSetupAllowed = (error: unknown) => META_NEW_SETUP_ALLOWED.has(message(error));

const emptyWabaStatus = (): OwnerChannelVaultStatus => ({
  configured: false, state: "OFF", connectionId: null, publicIdentifiers: null,
  secretValuesReturned: false, controlledRecipientConfigured: false, audience: "NONE",
});
const emptyMetaStatus = (): OwnerMetaAdsStatus => ({
  configured: false, state: "OFF", connectionId: null, referenceId: null, publicIdentifiers: null,
  boundWorkspaceId: null, boundCompanyId: null, activeBrainVerified: false,
  secretValuesReturned: false, writeCapability: false,
});

/** Student-owned composition for the private Meta/WABA Vault. Channel
 * corruption is isolated from the main Student Cloud startup. It remains
 * fail-closed for every channel operation and preserves the original
 * ciphertext until an explicit, valid Owner re-save succeeds. */
export class StudentChannelSetup {
  readonly wabaVault: OwnerChannelVault;
  readonly wabaManager: OwnerReceiveOnlyWhatsAppManager;
  #wabaUnavailableCode: string | null = null;
  #metaUnavailableCode: string | null = null;
  #metaNewSetupAllowed = false;

  #metaFailed(error: unknown): void {
    this.#metaUnavailableCode = metaFailure(error);
    this.#metaNewSetupAllowed = this.#metaUnavailableCode === META_RECONFIGURE && metaNewSetupAllowed(error);
  }

  constructor(
    readonly database: ApplicationDatabase,
    readonly root: string,
    readonly publicOrigin: string,
    readonly runOperation: StudentChannelOperation = work => work(),
    readonly controlledWriteRoot: string = join(root, "meta-ads-controlled-write"),
  ) {
    this.wabaVault = new OwnerChannelVault(join(root, "waba.key"), join(root, "waba.json"), publicOrigin);
    this.wabaManager = new OwnerReceiveOnlyWhatsAppManager(database, this.wabaVault);
  }

  #metaVault(binding: NonNullable<Awaited<ReturnType<typeof currentStudentMetaAdsBinding>>>): OwnerMetaAdsVault {
    return new OwnerMetaAdsVault(join(this.root, "meta-ads.key"), join(this.root, "meta-ads.json"), this.publicOrigin, binding);
  }

  async #inspectWaba(): Promise<void> {
    const status = await this.wabaVault.status();
    const runtimeRequired = status.configured && status.state !== "OFF";
    await this.wabaVault.assertCurrentOrigin();
    if (status.configured) await this.wabaManager.inspectConfiguredBinding();
    try { await this.wabaManager.initialize(); }
    catch (error) {
      if (runtimeRequired) throw new Error(WABA_RUNTIME_START_FAILED, { cause: error });
      throw error;
    }
    this.#wabaUnavailableCode = null;
  }

  async #inspectMeta(): Promise<void> {
    const binding = await currentStudentMetaAdsBinding(this.database);
    if (!binding) { this.#metaUnavailableCode = null; return; }
    const manager = new OwnerMetaAdsReadManager(this.database, this.#metaVault(binding));
    await manager.vault.assertCurrentOrigin();
    const status = await manager.status();
    if (status.configured) await manager.readConfiguration();
    this.#metaUnavailableCode = null;
  }

  async initialize(): Promise<void> {
    await this.runOperation(async () => {
      try { await this.#inspectWaba(); }
      catch (error) {
        this.#wabaUnavailableCode = wabaFailure(error);
        await this.wabaManager.stop().catch(() => undefined);
      }
      try { await this.#inspectMeta(); }
      catch (error) { this.#metaFailed(error); }
    });
  }

  async wabaStatus(): Promise<StudentChannelAvailability<OwnerChannelVaultStatus>> {
    try { return { status: await this.wabaVault.status(), unavailableCode: this.#wabaUnavailableCode }; }
    catch (error) {
      this.#wabaUnavailableCode ??= wabaFailure(error);
      return { status: emptyWabaStatus(), unavailableCode: this.#wabaUnavailableCode };
    }
  }

  async metaStatus(): Promise<StudentChannelAvailability<OwnerMetaAdsStatus>> {
    try {
      const binding = await currentStudentMetaAdsBinding(this.database);
      if (!binding) return { status: emptyMetaStatus(), unavailableCode: this.#metaUnavailableCode };
      return { status: await this.#metaVault(binding).status(), unavailableCode: this.#metaUnavailableCode };
    } catch (error) {
      if (!this.#metaUnavailableCode) this.#metaFailed(error);
      return { status: emptyMetaStatus(), unavailableCode: this.#metaUnavailableCode };
    }
  }

  async saveWabaCredentials(raw: unknown): Promise<void> {
    if (this.#wabaUnavailableCode && this.#wabaUnavailableCode !== WABA_DOMAIN_CHANGED) {
      throw new Error(this.#wabaUnavailableCode);
    }
    // A re-save (new App Secret, token or IDs, or a changed domain) keeps the Connection ID the database binding
    // already uses. A fresh random ID would orphan that binding (BINDING_CONFLICT at step 2, MISMATCH at step 3).
    // The Vault reads the existing ID under its own write lock, so a concurrent adopt cannot slip in between.
    await this.wabaManager.saveCredentials(raw, { keepExistingConnectionId: true });
    this.#wabaUnavailableCode = null;
  }

  async metaManager(allowDomainReconfigure = false): Promise<OwnerMetaAdsReadManager> {
    if (this.#metaUnavailableCode && !(allowDomainReconfigure
      && (this.#metaUnavailableCode === META_DOMAIN_CHANGED || this.#metaNewSetupAllowed))) {
      throw new MetaBoundaryError("RECONFIGURATION_REQUIRED");
    }
    const binding = await currentStudentMetaAdsBinding(this.database);
    if (!binding) throw new Error("OWNER_META_ADS_ACTIVE_BRAIN_REQUIRED");
    const manager = new OwnerMetaAdsReadManager(this.database, this.#metaVault(binding));
    if (!allowDomainReconfigure) {
      try { await manager.vault.assertCurrentOrigin(); }
      catch (error) {
        this.#metaFailed(error);
        throw new MetaBoundaryError("RECONFIGURATION_REQUIRED");
      }
    }
    return manager;
  }

  async saveMetaCredentials(raw: unknown): Promise<OwnerMetaAdsStatus> {
    const manager = await this.metaManager(true);
    if (this.#metaUnavailableCode && this.#metaUnavailableCode !== META_DOMAIN_CHANGED && !this.#metaNewSetupAllowed) {
      throw new MetaBoundaryError("RECONFIGURATION_REQUIRED");
    }
    const status = await manager.saveCredentials(raw);
    this.#metaUnavailableCode = null;
    this.#metaNewSetupAllowed = false;
    return status;
  }

  channel(): WhatsAppDashboardChannelService | undefined {
    return this.#wabaUnavailableCode ? undefined : this.wabaManager.channel();
  }

  /** What the Settings WhatsApp card shows in the student cloud: the private Vault, never environment variables. */
  async dashboardSummary() {
    const { status, unavailableCode } = await this.wabaStatus();
    return { source: "STUDENT_VAULT" as const, configuration: status.configured ? "CONFIGURED" : "NOT_CONFIGURED",
      mode: status.state, audience: status.audience, running: Boolean(this.channel()), unavailableCode };
  }

  async wabaMutate<T>(work: () => Promise<T>): Promise<T> {
    if (this.#wabaUnavailableCode) throw new Error(this.#wabaUnavailableCode);
    return this.runOperation(work);
  }

  /** A decryptable channel whose optional runtime failed may be placed OFF by
   * an authenticated Owner. Corrupt/dangerous Vaults and domain mismatches do
   * not enter this path and remain fail-closed for support review/re-save. */
  async emergencyDisableWaba(): Promise<void> {
    if (this.#wabaUnavailableCode && this.#wabaUnavailableCode !== WABA_RUNTIME_START_FAILED) {
      throw new Error(this.#wabaUnavailableCode);
    }
    await this.runOperation(() => this.wabaManager.disable());
    this.#wabaUnavailableCode = null;
  }

  async handleWebhook(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.#wabaUnavailableCode) {
      markWebhookRejection(response, this.#wabaUnavailableCode);
      response.writeHead(409, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ code: this.#wabaUnavailableCode }));
      return;
    }
    await this.wabaManager.handleWebhook(request, response);
  }

  mutate<T>(work: () => Promise<T>): Promise<T> { return this.runOperation(work); }
  stop(): Promise<void> { return this.wabaManager.stop(); }
}
