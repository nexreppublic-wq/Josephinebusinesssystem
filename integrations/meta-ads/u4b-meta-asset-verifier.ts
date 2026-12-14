import { createHash } from "node:crypto";

import type { MetaCredentialScope } from "./credentials.js";
import { canonicalJson } from "./write-execution/contracts.js";
import { containsForbiddenClaim, U4B_PAGE_TOKEN_SCOPES, type MetaAdAccountAssetVerifier, type MetaAssetVerificationEvidence,
  type U4bAccountBindingEvidence, type U4bCreativeEvidence, type U4bPageAdvertiseAccess, type U4bRegionalIdentitySuggestion,
  type U4bTokenPageAccess,
  type VerifiedAssetKind } from "./u4b-mvp.js";

const EDGE: Record<VerifiedAssetKind, string> = { PIXEL: "adspixels", CUSTOM_AUDIENCE: "customaudiences", CREATIVE: "adcreatives" };
type GraphAsset = { id?: unknown; name?: unknown; body?: unknown; title?: unknown; object_story_spec?: unknown };
type GraphPage = { data?: GraphAsset[]; paging?: { cursors?: { after?: unknown } } };
export interface U4bMetaAssetVault {
  readonly binding: { workspaceId: string; companyId: string; activeVersionId: string };
  readConfiguration(): Promise<{ state: "OFF" | "READ_ONLY"; connectionId: string; referenceId: string;
    adAccountId: string; graphApiVersion: string; expectedCurrency: string }>;
  withToken<T>(scope: MetaCredentialScope, use: (token: string) => Promise<T>): Promise<T>;
}

function sha(value: unknown) { return createHash("sha256").update(canonicalJson(value)).digest("hex"); }
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
// v2.3.3: the same fixed codes as before. `detail` names the exact check that failed; `actual` is the value Meta
// (or the READ setup) holds, shown on the Owner settings page only. Neither carries a token or a Graph error message.
function rejected(code: string, detail: string, actual?: unknown): Error {
  return Object.assign(new Error(code), { detail, ...(typeof actual === "string" ? { actual: actual.slice(0, 255) } : {}) });
}
function graphDetail(status: number, body: unknown): string {
  const metaCode = object(object(body)?.error)?.code;
  return `GRAPH_HTTP_${Number.isInteger(status) ? status : 0}`
    + (typeof metaCode === "number" && Number.isSafeInteger(metaCode) && metaCode >= 0 ? `_META_${metaCode}` : "");
}
function string(value: unknown): string | null { return typeof value === "string" && value.trim() ? value.trim() : null; }
function collectCreativeStrings(value: unknown, output: string[] = []): string[] {
  if (typeof value === "string") { const normalized = value.trim(); if (normalized) output.push(normalized); }
  else if (Array.isArray(value)) for (const entry of value) collectCreativeStrings(entry, output);
  else if (value && typeof value === "object") for (const entry of Object.values(value)) collectCreativeStrings(entry, output);
  return output;
}

function collectCreativeDestinations(value: Record<string, unknown>, output: { urls: string[]; ctas: string[] }, child = false) {
  const direct = string(value.link); if (direct) output.urls.push(direct);
  const action = object(value.call_to_action), actionValue = object(action?.value);
  const actionLink = string(actionValue?.link); if (actionLink) output.urls.push(actionLink);
  const actionType = string(action?.type); if (actionType) output.ctas.push(actionType);
  const attachments = value.child_attachments;
  if (attachments !== undefined) {
    if (!Array.isArray(attachments) || attachments.length === 0) throw new Error("U4B_CREATIVE_FIELDS_UNAVAILABLE");
    for (const entry of attachments) {
      const attachment = object(entry); if (!attachment) throw new Error("U4B_CREATIVE_FIELDS_UNAVAILABLE");
      const beforeUrls = output.urls.length, beforeCtas = output.ctas.length;
      collectCreativeDestinations(attachment, output, true);
      if (output.urls.length === beforeUrls || output.ctas.length === beforeCtas) {
        throw new Error("U4B_CREATIVE_FIELDS_UNAVAILABLE");
      }
    }
  }
  if (child && !direct && !actionLink) throw new Error("U4B_CREATIVE_FIELDS_UNAVAILABLE");
}

export function extractCreativeEvidence(asset: GraphAsset): U4bCreativeEvidence {
  const story = object(asset.object_story_spec); if (!story) throw new Error("U4B_CREATIVE_FIELDS_UNAVAILABLE");
  const link = object(story.link_data), video = object(story.video_data);
  if ((link ? 1 : 0) + (video ? 1 : 0) !== 1) throw new Error("U4B_CREATIVE_TYPE_UNSUPPORTED");
  const data = link ?? video!; const destinations = { urls: [] as string[], ctas: [] as string[] };
  collectCreativeDestinations(data, destinations);
  const urls = [...new Set(destinations.urls)], ctas = [...new Set(destinations.ctas)];
  if (urls.length > 1) throw new Error("U4B_CREATIVE_DESTINATION_CONFLICT");
  if (ctas.length > 1) throw new Error("U4B_CREATIVE_CTA_CONFLICT");
  const destinationUrl = urls[0] ?? null, cta = ctas[0] ?? null;
  const visibleCopy = [asset.body, asset.title, data.message, data.name, data.description, data.title]
    .map(string).filter((value): value is string => value !== null);
  const copy = [...new Set(collectCreativeStrings({ body: asset.body ?? null, title: asset.title ?? null,
    object_story_spec: asset.object_story_spec ?? null }))].sort();
  if (!destinationUrl || !cta || visibleCopy.length === 0 || copy.length === 0) throw new Error("U4B_CREATIVE_FIELDS_UNAVAILABLE");
  const normalized = { destinationUrl, cta, copy, visibleCopy };
  return { destinationUrl, cta, copySha256: sha(copy), creativeFieldsSha256: sha(normalized) };
}

export class OwnerVaultMetaAssetVerifier implements MetaAdAccountAssetVerifier {
  constructor(readonly vault: U4bMetaAssetVault, readonly now: () => Date = () => new Date(), readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  async context(input: { adAccountId: string; expectedCurrency: "MYR" }): Promise<U4bAccountBindingEvidence> {
    const configuration = await this.vault.readConfiguration();
    if (configuration.state !== "READ_ONLY") throw rejected("U4B_META_ACCOUNT_CURRENCY_MISMATCH", "READ_NOT_READ_ONLY");
    if (configuration.adAccountId !== input.adAccountId) {
      throw rejected("U4B_META_ACCOUNT_CURRENCY_MISMATCH", "READ_ACCOUNT_DIFFERS", configuration.adAccountId);
    }
    if (configuration.expectedCurrency !== input.expectedCurrency) throw rejected("U4B_META_ACCOUNT_CURRENCY_MISMATCH", "READ_CURRENCY_NOT_MYR");
    const account = await this.vault.withToken({ workspaceId: this.vault.binding.workspaceId,
      connectionId: configuration.connectionId, referenceId: configuration.referenceId }, async token => {
      const url = new URL(`https://graph.facebook.com/${configuration.graphApiVersion}/act_${configuration.adAccountId}`);
      url.searchParams.set("fields", "id,currency");
      const response = await this.fetchImpl(url, { method: "GET", redirect: "error",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
      const body = await response.json().catch(() => null) as { id?: unknown; currency?: unknown } | null;
      if (response.status !== 200) throw rejected("U4B_META_ACCOUNT_CURRENCY_MISMATCH", graphDetail(response.status, body));
      if (String(body?.id ?? "").replace(/^act_/, "") !== input.adAccountId) {
        throw rejected("U4B_META_ACCOUNT_CURRENCY_MISMATCH", "GRAPH_ACCOUNT_ID_DIFFERS");
      }
      if (body?.currency !== "MYR") throw rejected("U4B_META_ACCOUNT_CURRENCY_MISMATCH", "GRAPH_CURRENCY_NOT_MYR", body?.currency);
      return { adAccountId: input.adAccountId, actualCurrency: "MYR" as const };
    });
    const stable = { workspaceId: this.vault.binding.workspaceId, companyId: this.vault.binding.companyId,
      activeVersionId: this.vault.binding.activeVersionId, connectionId: configuration.connectionId,
      adAccountId: account.adAccountId, graphApiVersion: configuration.graphApiVersion,
      expectedCurrency: "MYR" as const, actualCurrency: account.actualCurrency, httpMethod: "GET" as const };
    return { ...stable, verifiedAt: this.now().toISOString(), evidenceSha256: sha(stable) };
  }

  async verify(input: { adAccountId: string; kind: VerifiedAssetKind; asset: { id: string; name: string };
    forbiddenCopyTerms: readonly string[]; expectedDestinationUrl?: string; expectedCta?: string }): Promise<MetaAssetVerificationEvidence> {
    const context = await this.context({ adAccountId: input.adAccountId, expectedCurrency: "MYR" });
    const configuration = await this.vault.readConfiguration();
    return this.vault.withToken({ workspaceId: this.vault.binding.workspaceId, connectionId: configuration.connectionId,
      referenceId: configuration.referenceId }, async token => {
      let after: string | null = null;
      for (let page = 0; page < 20; page += 1) {
        const url = new URL(`https://graph.facebook.com/${configuration.graphApiVersion}/act_${configuration.adAccountId}/${EDGE[input.kind]}`);
        url.searchParams.set("limit", "100");
        url.searchParams.set("fields", input.kind === "CREATIVE" ? "id,name,body,title,object_story_spec" : "id,name");
        if (after) url.searchParams.set("after", after);
        const response = await this.fetchImpl(url, { method: "GET", redirect: "error",
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
        const body = await response.json().catch(() => null) as GraphPage | null;
        if (response.status !== 200) throw rejected("U4B_META_ASSET_GET_FAILED", graphDetail(response.status, body));
        if (!Array.isArray(body?.data)) throw rejected("U4B_META_ASSET_GET_FAILED", "GRAPH_DATA_MISSING");
        const found = body.data.find(value => value.id === input.asset.id);
        if (found) {
          if (found.name !== input.asset.name) throw rejected("U4B_META_ASSET_ACCOUNT_MISMATCH", "NAME_MISMATCH", found.name);
          const creative = input.kind === "CREATIVE" ? extractCreativeEvidence(found) : null;
          if (creative && creative.destinationUrl !== input.expectedDestinationUrl) {
            throw rejected("U4B_CREATIVE_DESTINATION_CTA_MISMATCH", "DESTINATION_URL_MISMATCH", creative.destinationUrl);
          }
          if (creative && creative.cta !== input.expectedCta) {
            throw rejected("U4B_CREATIVE_DESTINATION_CTA_MISMATCH", "CTA_MISMATCH", creative.cta);
          }
          if (creative && containsForbiddenClaim({ body: found.body ?? null, title: found.title ?? null,
            object_story_spec: found.object_story_spec ?? null }, input.forbiddenCopyTerms)) {
            throw new Error("U4B_CREATIVE_FORBIDDEN_CLAIM");
          }
          const verifiedAt = this.now().toISOString();
          const evidence = { kind: input.kind, assetId: input.asset.id, assetName: input.asset.name,
            adAccountId: input.adAccountId, httpMethod: "GET" as const, verifiedAt,
            accountEvidenceSha256: context.evidenceSha256, creative };
          return { ...evidence, evidenceSha256: sha(evidence) };
        }
        const cursor = body.paging?.cursors?.after;
        if (typeof cursor !== "string" || !cursor || cursor === after) break;
        after = cursor;
      }
      throw rejected("U4B_META_ASSET_ACCOUNT_MISMATCH", "NOT_FOUND_IN_ACCOUNT");
    });
  }

  /**
   * REGIONAL-ID: read-only GET of the Malaysia advertiser / payer pairs this account's existing Ad Sets use.
   * Only pairs under MALAYSIA_UNIVERSAL with two numeric identity IDs count; most-used first. Nothing is written.
   */
  async regionalIdentitySuggestions(input: { adAccountId: string }): Promise<U4bRegionalIdentitySuggestion[]> {
    await this.context({ adAccountId: input.adAccountId, expectedCurrency: "MYR" });
    const configuration = await this.vault.readConfiguration();
    return this.vault.withToken({ workspaceId: this.vault.binding.workspaceId, connectionId: configuration.connectionId,
      referenceId: configuration.referenceId }, async token => {
      const counts = new Map<string, U4bRegionalIdentitySuggestion>();
      let after: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const url = new URL(`https://graph.facebook.com/${configuration.graphApiVersion}/act_${configuration.adAccountId}/adsets`);
        url.searchParams.set("limit", "100");
        url.searchParams.set("fields", "regional_regulated_categories,regional_regulation_identities");
        if (after) url.searchParams.set("after", after);
        const response = await this.fetchImpl(url, { method: "GET", redirect: "error",
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
        const body = await response.json().catch(() => null) as { data?: unknown; paging?: { cursors?: { after?: unknown } } } | null;
        if (response.status !== 200) throw rejected("U4B_IDENTITY_SUGGESTION_GET_FAILED", graphDetail(response.status, body));
        if (!Array.isArray(body?.data)) throw rejected("U4B_IDENTITY_SUGGESTION_GET_FAILED", "GRAPH_DATA_MISSING");
        for (const entry of body.data) {
          const adSet = object(entry), identities = object(adSet?.regional_regulation_identities);
          const categories = adSet?.regional_regulated_categories;
          const beneficiaryId = identities?.universal_beneficiary, payerId = identities?.universal_payer;
          if (!Array.isArray(categories) || !categories.includes("MALAYSIA_UNIVERSAL")
            || typeof beneficiaryId !== "string" || !/^\d{1,40}$/.test(beneficiaryId)
            || typeof payerId !== "string" || !/^\d{1,40}$/.test(payerId)) continue;
          const key = `${beneficiaryId}:${payerId}`, found = counts.get(key);
          counts.set(key, { beneficiaryId, payerId, adSetCount: (found?.adSetCount ?? 0) + 1 });
        }
        const cursor = body.paging?.cursors?.after;
        if (typeof cursor !== "string" || !cursor || cursor === after) break;
        after = cursor;
      }
      return [...counts.values()].sort((left, right) => right.adSetCount - left.adSetCount
        || left.beneficiaryId.localeCompare(right.beneficiaryId) || left.payerId.localeCompare(right.payerId)).slice(0, 10);
    });
  }

  /**
   * TOKEN-SCOPE (Owner 2026-11-10): read-only GET of me/permissions with the vault Token. A page scope counts only when
   * its status is "granted". Also GETs me?fields=id,name so the page can say which system user the Token belongs to;
   * that GET failing leaves id / name null and never blocks. No debug_token (it would need the App Secret).
   */
  async tokenPageAccess(): Promise<U4bTokenPageAccess> {
    const configuration = await this.vault.readConfiguration();
    if (configuration.state !== "READ_ONLY") throw rejected("U4B_TOKEN_CHECK_GET_FAILED", "READ_NOT_READ_ONLY");
    const missingScopes = await this.vault.withToken({ workspaceId: this.vault.binding.workspaceId, connectionId: configuration.connectionId,
      referenceId: configuration.referenceId }, async token => {
      const get = (url: URL) => this.fetchImpl(url, { method: "GET", redirect: "error",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
      const permissionsUrl = new URL(`https://graph.facebook.com/${configuration.graphApiVersion}/me/permissions`);
      permissionsUrl.searchParams.set("fields", "permission,status");
      permissionsUrl.searchParams.set("limit", "100");
      const response = await get(permissionsUrl);
      const body = await response.json().catch(() => null) as unknown;
      if (response.status !== 200) throw rejected("U4B_TOKEN_CHECK_GET_FAILED", graphDetail(response.status, body));
      const data = object(body)?.data;
      if (!Array.isArray(data)) throw rejected("U4B_TOKEN_CHECK_GET_FAILED", "GRAPH_DATA_MISSING");
      const granted = new Set(data.flatMap(entry => {
        const value = object(entry);
        return value?.status === "granted" && typeof value.permission === "string" ? [value.permission] : [];
      }));
      return U4B_PAGE_TOKEN_SCOPES.filter(scope => !granted.has(scope));
    });
    // Who the Token belongs to is shown only when Meta says so.
    const owner = await this.tokenOwner().catch(() => ({ id: null, name: null }));
    return { ...owner, missingScopes };
  }

  /** TOKEN-SCOPE: read-only GET me?fields=id,name — which system user the vault Token belongs to. Throws when unknown. */
  async tokenOwner(): Promise<{ id: string | null; name: string | null }> {
    const configuration = await this.vault.readConfiguration();
    if (configuration.state !== "READ_ONLY") throw rejected("U4B_TOKEN_CHECK_GET_FAILED", "READ_NOT_READ_ONLY");
    return this.vault.withToken({ workspaceId: this.vault.binding.workspaceId, connectionId: configuration.connectionId,
      referenceId: configuration.referenceId }, async token => {
      const url = new URL(`https://graph.facebook.com/${configuration.graphApiVersion}/me`);
      url.searchParams.set("fields", "id,name");
      const response = await this.fetchImpl(url, { method: "GET", redirect: "error",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
      const body = await response.json().catch(() => null) as unknown, value = object(body);
      if (response.status !== 200) throw rejected("U4B_TOKEN_CHECK_GET_FAILED", graphDetail(response.status, body));
      const id = typeof value?.id === "string" && /^\d{1,40}$/.test(value.id) ? value.id : null;
      const name = typeof value?.name === "string" && value.name.trim() ? value.name.trim().slice(0, 100) : null;
      if (!id && !name) throw rejected("U4B_TOKEN_CHECK_GET_FAILED", "GRAPH_DATA_MISSING");
      return { id, name };
    });
  }

  /**
   * PAGE-CHECK (Owner 2026-11-10): read-only GET of each Creative's object_story_spec.page_id, then of
   * me/accounts?fields=id,tasks for the token's own pages. A page counts only when its tasks include ADVERTISE.
   * Throws (fixed code + detail) whenever it cannot tell; nothing is written or stored.
   */
  async pageAdvertiseAccess(input: { creativeIds: readonly string[] }): Promise<U4bPageAdvertiseAccess[]> {
    const configuration = await this.vault.readConfiguration();
    if (configuration.state !== "READ_ONLY") throw rejected("U4B_PAGE_CHECK_GET_FAILED", "READ_NOT_READ_ONLY");
    return this.vault.withToken({ workspaceId: this.vault.binding.workspaceId, connectionId: configuration.connectionId,
      referenceId: configuration.referenceId }, async token => {
      const get = async (url: URL) => {
        const response = await this.fetchImpl(url, { method: "GET", redirect: "error",
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
        const body = await response.json().catch(() => null) as unknown;
        if (response.status !== 200) throw rejected("U4B_PAGE_CHECK_GET_FAILED", graphDetail(response.status, body));
        return object(body) ?? {};
      };
      const pages = new Map<string, string>();
      for (const creativeId of new Set(input.creativeIds)) {
        if (!/^\d{1,40}$/.test(creativeId)) throw rejected("U4B_PAGE_CHECK_GET_FAILED", "CREATIVE_ID_INVALID");
        const url = new URL(`https://graph.facebook.com/${configuration.graphApiVersion}/${creativeId}`);
        url.searchParams.set("fields", "id,object_story_spec");
        const pageId = object((await get(url)).object_story_spec)?.page_id;
        if (typeof pageId !== "string" || !/^\d{1,40}$/.test(pageId)) throw rejected("U4B_PAGE_CHECK_GET_FAILED", "CREATIVE_PAGE_ID_MISSING");
        pages.set(creativeId, pageId);
      }
      const tasks = new Map<string, readonly unknown[]>();
      let after: string | null = null, complete = false;
      for (let page = 0; page < 5; page += 1) {
        const url = new URL(`https://graph.facebook.com/${configuration.graphApiVersion}/me/accounts`);
        url.searchParams.set("fields", "id,tasks");
        url.searchParams.set("limit", "100");
        if (after) url.searchParams.set("after", after);
        const body = await get(url);
        if (!Array.isArray(body.data)) throw rejected("U4B_PAGE_CHECK_GET_FAILED", "GRAPH_DATA_MISSING");
        for (const entry of body.data) {
          const value = object(entry);
          if (typeof value?.id === "string") tasks.set(value.id, Array.isArray(value.tasks) ? value.tasks : []);
        }
        const cursor = object(object(body.paging)?.cursors)?.after, next = object(body.paging)?.next;
        if (typeof cursor !== "string" || !cursor || cursor === after || typeof next !== "string") { complete = true; break; }
        after = cursor;
      }
      return [...pages].map(([creativeId, pageId]) => {
        const found = tasks.get(pageId);
        // A page missing from an unfinished list is unknown, not missing.
        if (!found && !complete) throw rejected("U4B_PAGE_CHECK_GET_FAILED", "PAGE_LIST_INCOMPLETE");
        return { creativeId, pageId, advertise: found?.includes("ADVERTISE") ?? false };
      });
    });
  }
}
