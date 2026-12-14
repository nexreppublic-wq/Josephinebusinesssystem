import { createHash } from "node:crypto";
import { z } from "zod";

import type { ApplicationDatabase } from "../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import type { OwnerChannelVault, OwnerChannelVaultInput } from "./owner-channel-vault.js";
import { safeOwnerMetaOwnershipDiagnostic, type OwnerMetaOwnershipDiagnostic,
  type OwnerMetaOwnershipStage } from "./owner-meta-ownership-diagnostics.js";

type Transport = (url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status" | "json">>;
const DebugSchema = z.object({ data: z.object({ app_id: z.string(), is_valid: z.literal(true),
  scopes: z.array(z.string()), granular_scopes: z.array(z.object({ scope: z.string(),
    target_ids: z.array(z.string()).optional() }).passthrough()) }).passthrough() }).passthrough();
const WabaSchema = z.object({ id: z.string(), owner_business_info: z.object({ id: z.string() }).passthrough().optional() }).passthrough();
const PhonesSchema = z.object({ data: z.array(z.object({ id: z.string() }).passthrough()) }).passthrough();
const MetaErrorSchema = z.object({ error: z.object({ code: z.number().int().optional(),
  error_subcode: z.number().int().optional() }).passthrough() }).passthrough();
const requiredScopes = ["whatsapp_business_management", "whatsapp_business_messaging"] as const;
// Meta could not be reached, timed out or answered 5xx. This is never a missing permission and never a fallback.
const RETRY_LATER = "OWNER_CHANNEL_META_RETRY_LATER";

type DiagnosticSink = (event: OwnerMetaOwnershipDiagnostic) => Promise<unknown> | unknown;
type GraphResult = { status: number; body: unknown; metaErrorCode: number | null; metaErrorSubcode: number | null };

function metaError(body: unknown): { code: number | null; subcode: number | null } {
  const parsed = MetaErrorSchema.safeParse(body);
  return parsed.success ? { code: parsed.data.error.code ?? null, subcode: parsed.data.error.error_subcode ?? null }
    : { code: null, subcode: null };
}

function permissionCode(scope: typeof requiredScopes[number]): string {
  return `OWNER_CHANNEL_REQUIRED_PERMISSION_${scope.toUpperCase()}`;
}

// Meta's explicit permission answer: 400/403 with error code 10, 100 or 200. Only this is reported as a missing permission.
function ownerFieldPermissionUnavailable(result: GraphResult): boolean {
  return [400, 403].includes(result.status) && result.metaErrorCode !== null
    && [10, 100, 200].includes(result.metaErrorCode);
}

export interface OwnerMetaOwnershipVerifier {
  verify(input: OwnerChannelVaultInput): Promise<{ appId: string; businessAccountId: string; wabaId: string; phoneNumberId: string }>;
}

export class GraphOwnerMetaOwnershipVerifier implements OwnerMetaOwnershipVerifier {
  constructor(readonly transport: Transport = fetch, readonly diagnostics: DiagnosticSink = safeOwnerMetaOwnershipDiagnostic,
    readonly serverLog: (line: string) => void = line => console.warn(line)) {}
  async #emit(stage: OwnerMetaOwnershipStage, outcome: OwnerMetaOwnershipDiagnostic["outcome"], failureCode: string | null,
    result?: GraphResult): Promise<void> {
    const event = { stage, outcome, failureCode, httpStatus: result?.status ?? null,
      metaErrorCode: result?.metaErrorCode ?? null, metaErrorSubcode: result?.metaErrorSubcode ?? null };
    // The student cloud does not switch the diagnostic file on, so every FALLBACK reason also goes to the
    // server log. Fixed codes and numbers only: never IDs, tokens or secrets.
    if (outcome === "FALLBACK") this.serverLog(JSON.stringify({ kind: "OWNER_META_OWNERSHIP_FALLBACK", ...event }));
    await this.diagnostics(event);
  }
  async #read(stage: OwnerMetaOwnershipStage, url: URL, authorization: string): Promise<GraphResult> {
    let response: Awaited<ReturnType<Transport>>;
    try {
      response = await this.transport(url.toString(), { method: "GET", headers: { authorization, accept: "application/json" },
        redirect: "error", signal: AbortSignal.timeout(15_000) });
    } catch {
      // Network failure or the 15-second timeout. The diagnostic keeps the cause; the Owner is told to retry later.
      await this.#emit(stage, "FAIL", `OWNER_CHANNEL_${stage}_NETWORK_FAILED`);
      throw new Error(RETRY_LATER);
    }
    let body: unknown = null;
    try { body = await response.json(); } catch { /* fixed response-invalid code below */ }
    const error = metaError(body);
    const result = { status: response.status, body, metaErrorCode: error.code, metaErrorSubcode: error.subcode };
    // A Meta 5xx stops here at every stage, so it can never become a permission error or an ownership fallback.
    if (result.status >= 500 && result.status <= 599) {
      await this.#emit(stage, "FAIL", `OWNER_CHANNEL_${stage}_META_SERVER_ERROR`, result);
      throw new Error(RETRY_LATER);
    }
    return result;
  }
  async #fail(stage: OwnerMetaOwnershipStage, code: string, result?: GraphResult): Promise<never> {
    await this.#emit(stage, "FAIL", code, result);
    throw new Error(code);
  }
  async verify(input: OwnerChannelVaultInput) {
    const root = `https://graph.facebook.com/${input.graphApiVersion}`;
    const debugUrl = new URL(`${root}/debug_token`);
    // Meta's official debug_token contract is GET with input_token. The URL is never written to local diagnostics.
    debugUrl.searchParams.set("input_token", input.accessToken);
    const debugResult = await this.#read("TOKEN_DEBUG", debugUrl, `Bearer ${input.metaAppId}|${input.metaAppSecret}`);
    if (debugResult.status < 200 || debugResult.status >= 300) {
      await this.#fail("TOKEN_DEBUG", "OWNER_CHANNEL_TOKEN_DEBUG_FAILED", debugResult);
    }
    const debug = DebugSchema.safeParse(debugResult.body);
    if (!debug.success) return await this.#fail("TOKEN_DEBUG", "OWNER_CHANNEL_TOKEN_DEBUG_INVALID", debugResult);
    if (debug.data.data.app_id !== input.metaAppId) await this.#fail("TOKEN_DEBUG", "OWNER_CHANNEL_META_APP_MISMATCH", debugResult);
    const missingScope = requiredScopes.find(scope => !debug.data.data.scopes.includes(scope));
    if (missingScope) await this.#fail("TOKEN_DEBUG", permissionCode(missingScope), debugResult);
    const managementScope = debug.data.data.granular_scopes.find(scope =>
      scope.scope === "whatsapp_business_management");
    // Meta omits target_ids when the debugger reports "Applies to all objects". In that case the
    // exact WABA access proof remains the bounded phone-list read below; a present target_ids list
    // must still contain this WABA and an absent management granular scope remains fail-closed.
    const wabaTargetVerified = managementScope !== undefined
      && (managementScope.target_ids === undefined || managementScope.target_ids.includes(input.wabaId));
    if (!wabaTargetVerified) await this.#fail("TOKEN_DEBUG", "OWNER_CHANNEL_META_WABA_SCOPE_MISMATCH", debugResult);
    await this.#emit("TOKEN_DEBUG", "PASS", null, debugResult);

    // The owning Business is informational only. When Meta does not tell us, or names a different Business,
    // the reason is recorded as a FALLBACK; the exact phone list of this WABA below still decides.
    const wabaResult = await this.#read("WABA_OWNER", new URL(`${root}/${input.wabaId}?fields=id,owner_business_info{id}`),
      `Bearer ${input.accessToken}`);
    if (wabaResult.status < 200 || wabaResult.status >= 300) {
      if (!ownerFieldPermissionUnavailable(wabaResult)) {
        await this.#fail("WABA_OWNER", "OWNER_CHANNEL_WABA_OWNER_FAILED", wabaResult);
      }
      await this.#emit("WABA_OWNER", "FALLBACK", "OWNER_CHANNEL_WABA_OWNER_PERMISSION_FALLBACK", wabaResult);
    } else {
      const waba = WabaSchema.safeParse(wabaResult.body);
      if (!waba.success) return await this.#fail("WABA_OWNER", "OWNER_CHANNEL_WABA_OWNER_INVALID", wabaResult);
      if (waba.data.id !== input.wabaId) {
        await this.#fail("WABA_OWNER", "OWNER_CHANNEL_META_BUSINESS_WABA_MISMATCH", wabaResult);
      }
      if (waba.data.owner_business_info) {
        if (waba.data.owner_business_info.id !== input.businessAccountId) {
          await this.#emit("WABA_OWNER", "FALLBACK", "OWNER_CHANNEL_WABA_OWNER_BUSINESS_DIFFERENT_FALLBACK", wabaResult);
        } else {
          await this.#emit("WABA_OWNER", "PASS", null, wabaResult);
        }
      } else {
        await this.#emit("WABA_OWNER", "FALLBACK", "OWNER_CHANNEL_WABA_OWNER_UNAVAILABLE_FALLBACK", wabaResult);
      }
    }

    const phoneResult = await this.#read("PHONE_LIST", new URL(`${root}/${input.wabaId}/phone_numbers?fields=id&limit=100`),
      `Bearer ${input.accessToken}`);
    if (phoneResult.status < 200 || phoneResult.status >= 300) {
      await this.#fail("PHONE_LIST", ownerFieldPermissionUnavailable(phoneResult)
        ? permissionCode("whatsapp_business_management") : "OWNER_CHANNEL_PHONE_LIST_FAILED", phoneResult);
    }
    const phones = PhonesSchema.safeParse(phoneResult.body);
    if (!phones.success) return await this.#fail("PHONE_LIST", "OWNER_CHANNEL_PHONE_LIST_INVALID", phoneResult);
    if (!phones.data.data.some(phone => phone.id === input.phoneNumberId)) {
      await this.#fail("PHONE_LIST", "OWNER_CHANNEL_META_PHONE_MISMATCH", phoneResult);
    }
    await this.#emit("PHONE_LIST", "PASS", null, phoneResult);
    return { appId: input.metaAppId, businessAccountId: input.businessAccountId,
      wabaId: input.wabaId, phoneNumberId: input.phoneNumberId };
  }
}

type Row = { id: string; companyId: string; metaAppId: string; businessAccountId: string; wabaId: string;
  phoneNumberId: string; webhookPublicUrl: string; state: string; transportMode: string };

const select = `SELECT id,company_id AS "companyId",meta_app_id AS "metaAppId",business_account_id AS "businessAccountId",
  waba_id AS "wabaId",phone_number_id AS "phoneNumberId",webhook_public_url AS "webhookPublicUrl",state,
  transport_mode AS "transportMode" FROM whatsapp_channel_connections`;

function exact(row: Row, companyId: string, value: OwnerChannelVaultInput): boolean {
  return row.id === value.connectionId && row.companyId === companyId && row.metaAppId === value.metaAppId
    && row.businessAccountId === value.businessAccountId && row.wabaId === value.wabaId
    && row.phoneNumberId === value.phoneNumberId && row.webhookPublicUrl === value.webhookPublicUrl
    && row.state === "CONNECTED" && row.transportMode === "PURE_CLOUD";
}

/** Same company, App, Business, WABA and phone; only the Connection ID (and maybe the webhook URL) differs. */
function sameIdentityExceptConnection(row: Row, companyId: string, value: OwnerChannelVaultInput): boolean {
  return row.id !== value.connectionId && row.companyId === companyId && row.metaAppId === value.metaAppId
    && row.businessAccountId === value.businessAccountId && row.wabaId === value.wabaId
    && row.phoneNumberId === value.phoneNumberId && row.state === "CONNECTED"
    && row.transportMode === "PURE_CLOUD";
}

function sameIdentityExceptWebhook(row: Row, companyId: string, value: OwnerChannelVaultInput): boolean {
  return row.id === value.connectionId && row.companyId === companyId && row.metaAppId === value.metaAppId
    && row.businessAccountId === value.businessAccountId && row.wabaId === value.wabaId
    && row.phoneNumberId === value.phoneNumberId && row.state === "CONNECTED"
    && row.transportMode === "PURE_CLOUD";
}

export class OwnerChannelBindingService {
  constructor(readonly database: ApplicationDatabase, readonly vault: OwnerChannelVault,
    readonly verifier: OwnerMetaOwnershipVerifier, readonly now: () => Date = () => new Date()) {}

  async bind(): Promise<{ connectionId: string; outcome: "CREATED" | "EXACT_MATCH" | "RECONFIGURED" | "ADOPTED"; state: "CONNECTED"; transportMode: "PURE_CLOUD" }> {
    const loaded = await this.vault.configuration();
    if (loaded.state !== "OFF") throw new Error("OWNER_CHANNEL_BINDING_REQUIRES_OFF");
    const brain = await resolveAuthoritativeActiveCompanyBrain(this.database, { includeContent: false });
    if (!brain?.workspaceId) throw new Error("OWNER_CHANNEL_ACTIVE_BRAIN_REQUIRED");
    const verified = await this.verifier.verify({ connectionId: loaded.connectionId, ...loaded.config });
    if (verified.appId !== loaded.config.metaAppId || verified.businessAccountId !== loaded.config.businessAccountId
      || verified.wabaId !== loaded.config.wabaId || verified.phoneNumberId !== loaded.config.phoneNumberId) {
      throw new Error("OWNER_CHANNEL_META_OWNERSHIP_UNVERIFIED");
    }
    return this.database.transaction(async transaction => {
      const workspace = (await transaction.query<{ id: string }>(
        "SELECT id::text AS id FROM meta_workspaces WHERE id=$1 AND deployment_default=true FOR UPDATE", [brain.workspaceId])).rows[0];
      if (!workspace) throw new Error("OWNER_CHANNEL_WORKSPACE_SCOPE_MISMATCH");
      const active = await resolveAuthoritativeActiveCompanyBrain(transaction, { includeContent: false });
      if (!active?.workspaceId || active.workspaceId !== brain.workspaceId || active.companyId !== brain.companyId
        || active.versionId !== brain.versionId) throw new Error("OWNER_CHANNEL_ACTIVE_BRAIN_CHANGED");
      const rows = (await transaction.query<Row>(`${select} WHERE id=$1 OR phone_number_id=$2 OR (company_id=$3 AND waba_id=$4) FOR UPDATE`,
        [loaded.connectionId, loaded.config.phoneNumberId, brain.companyId, loaded.config.wabaId])).rows;
      if (rows.length) {
        if (rows.length === 1 && exact(rows[0]!, brain.companyId, { connectionId: loaded.connectionId, ...loaded.config })) {
          const policy = (await transaction.query<{ mode: string }>(
            "SELECT mode FROM whatsapp_reply_policies WHERE connection_id=$1 FOR UPDATE", [loaded.connectionId])).rows[0];
          if (policy?.mode !== "OFF") throw new Error("OWNER_CHANNEL_BINDING_CONFLICT");
          return { connectionId: loaded.connectionId, outcome: "EXACT_MATCH" as const, state: "CONNECTED" as const, transportMode: "PURE_CLOUD" as const };
        }
        if (rows.length === 1 && sameIdentityExceptWebhook(rows[0]!, brain.companyId,
          { connectionId: loaded.connectionId, ...loaded.config })) {
          const at = this.now().toISOString();
          await transaction.query("UPDATE whatsapp_reply_policies SET mode='OFF',rules='[]'::jsonb,revision=revision+1,updated_at=$2 WHERE connection_id=$1",
            [loaded.connectionId, at]);
          await transaction.query("UPDATE whatsapp_channel_connections SET webhook_public_url=$2,updated_at=$3,last_error_code=NULL WHERE id=$1",
            [loaded.connectionId, loaded.config.webhookPublicUrl, at]);
          const reconfigured = (await transaction.query<Row>(`${select} WHERE id=$1 FOR UPDATE`, [loaded.connectionId])).rows[0];
          if (!reconfigured || !exact(reconfigured, brain.companyId,
            { connectionId: loaded.connectionId, ...loaded.config })) {
            throw new Error("OWNER_CHANNEL_BINDING_POSTCHECK_FAILED");
          }
          return { connectionId: loaded.connectionId, outcome: "RECONFIGURED" as const,
            state: "CONNECTED" as const, transportMode: "PURE_CLOUD" as const };
        }
        // A re-save that produced a new Connection ID (older setup pages did) leaves the Vault pointing at an ID the
        // database never saw. Adopt the existing binding only when Meta ownership was just verified (above), the
        // company/App/Business/WABA/phone are identical, the channel is OFF (checked at the start) and the reply
        // policy is OFF; the Vault is re-keyed last, inside this transaction, and only if it is still the exact
        // record version loaded above (any save/rotate in between refuses it). Anything else stays a conflict.
        if (rows.length === 1 && sameIdentityExceptConnection(rows[0]!, brain.companyId,
          { connectionId: loaded.connectionId, ...loaded.config })) {
          const existing = rows[0]!;
          const policy = (await transaction.query<{ mode: string }>(
            "SELECT mode FROM whatsapp_reply_policies WHERE connection_id=$1 FOR UPDATE", [existing.id])).rows[0];
          if (policy?.mode !== "OFF") throw new Error("OWNER_CHANNEL_BINDING_CONFLICT");
          if (existing.webhookPublicUrl !== loaded.config.webhookPublicUrl) {
            await transaction.query("UPDATE whatsapp_channel_connections SET webhook_public_url=$2,updated_at=$3,last_error_code=NULL WHERE id=$1",
              [existing.id, loaded.config.webhookPublicUrl, this.now().toISOString()]);
          }
          const adopted = (await transaction.query<Row>(`${select} WHERE id=$1 FOR UPDATE`, [existing.id])).rows[0];
          if (!adopted || !exact(adopted, brain.companyId, { ...loaded.config, connectionId: existing.id })) {
            throw new Error("OWNER_CHANNEL_BINDING_POSTCHECK_FAILED");
          }
          await this.vault.adoptConnectionId({ connectionId: loaded.connectionId, ...loaded.revision }, existing.id);
          return { connectionId: existing.id, outcome: "ADOPTED" as const, state: "CONNECTED" as const, transportMode: "PURE_CLOUD" as const };
        }
        throw new Error("OWNER_CHANNEL_BINDING_CONFLICT");
      }
      const at = this.now().toISOString();
      const verificationReference = `META_OWNERSHIP_SHA256:${createHash("sha256").update(JSON.stringify({
        appId: verified.appId, businessAccountId: verified.businessAccountId, wabaId: verified.wabaId,
        phoneNumberId: verified.phoneNumberId, companyId: brain.companyId, workspaceId: brain.workspaceId,
      })).digest("hex")}`;
      await transaction.query(`INSERT INTO whatsapp_channel_connections(id,company_id,meta_app_id,business_account_id,waba_id,
        phone_number_id,display_phone_number,credential_reference,webhook_public_url,state,coexistence_evidence_at,last_error_code,
        created_at,updated_at,transport_mode,cloud_api_confirmed_at,cloud_api_confirmation_reference)
        VALUES($1,$2,$3,$4,$5,$6,NULL,$7,$8,'CONNECTED',NULL,NULL,$9,$9,'PURE_CLOUD',$9,$10)`,
      [loaded.connectionId, brain.companyId, loaded.config.metaAppId, loaded.config.businessAccountId, loaded.config.wabaId,
        loaded.config.phoneNumberId, `owner-meta-waba-vault:${loaded.connectionId}`, loaded.config.webhookPublicUrl, at, verificationReference]);
      await transaction.query(`INSERT INTO whatsapp_reply_policies(connection_id,mode,revision,rules,updated_at)
        VALUES($1,'OFF',0,'[]'::jsonb,$2) ON CONFLICT(connection_id) DO NOTHING`, [loaded.connectionId, at]);
      const created = (await transaction.query<Row>(`${select} WHERE id=$1 FOR UPDATE`, [loaded.connectionId])).rows[0];
      if (!created || !exact(created, brain.companyId, { connectionId: loaded.connectionId, ...loaded.config })) {
        throw new Error("OWNER_CHANNEL_BINDING_POSTCHECK_FAILED");
      }
      return { connectionId: loaded.connectionId, outcome: "CREATED" as const, state: "CONNECTED" as const, transportMode: "PURE_CLOUD" as const };
    });
  }
}
