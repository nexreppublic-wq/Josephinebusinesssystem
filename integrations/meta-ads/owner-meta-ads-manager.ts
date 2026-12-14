import { randomUUID } from "node:crypto";
import type { ApplicationDatabase } from "../../database/database.js";
import { MetaRepository } from "./repository.js";
import { OwnerMetaAdsInputSchema, type OwnerMetaAdsVault } from "./owner-meta-ads-vault.js";

export class OwnerMetaAdsReadManager {
  readonly repository: MetaRepository;
  constructor(database: ApplicationDatabase, readonly vault: OwnerMetaAdsVault) { this.repository = new MetaRepository(database); }

  status() { return this.vault.status(); }

  async saveCredentials(raw: unknown) {
    const input = OwnerMetaAdsInputSchema.parse(raw), workspaceId = this.vault.binding.workspaceId;
    const existing = await this.repository.connection(workspaceId), referenceId = existing?.credentialReference ?? randomUUID();
    const connection = await this.repository.prepareOwnerVaultRead(workspaceId, {
      adAccountId: input.adAccountId, businessId: input.businessId, graphVersion: input.graphApiVersion,
    }, referenceId);
    try {
      await this.vault.save(input, { connectionId: connection!.connectionId, referenceId });
    } catch (error) {
      // The database preparation is intentionally compensated to OFF if the
      // encrypted file write fails. The same form may then be saved again.
      await this.repository.suspendRead(workspaceId).catch(() => undefined);
      throw error;
    }
    return this.status();
  }

  async enableReadOnly() { await this.#assertDatabaseBinding(); return this.vault.setState("READ_ONLY"); }
  async disable() { await this.vault.setState("OFF"); await this.repository.suspendRead(this.vault.binding.workspaceId); return this.status(); }

  async readConfiguration() {
    const configuration = await this.vault.readConfiguration(); await this.#assertDatabaseBinding(); return configuration;
  }

  async #assertDatabaseBinding() {
    const status = await this.vault.status(), connection = await this.repository.connection(this.vault.binding.workspaceId);
    if (!status.configured || status.activeBrainVerified !== true || !connection || connection.connectionId !== status.connectionId
      || connection.credentialReference !== status.referenceId
      || connection.workspaceId !== this.vault.binding.workspaceId
      || connection.businessId !== status.publicIdentifiers?.businessId
      || connection.adAccountId !== status.publicIdentifiers?.adAccountId) throw new Error("OWNER_META_ADS_DATABASE_BINDING_REJECTED");
  }
}
