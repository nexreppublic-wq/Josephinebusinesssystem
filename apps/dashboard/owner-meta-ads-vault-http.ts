import type { IncomingMessage, ServerResponse } from "node:http";
import type { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import type { OwnerMetaAdsStatus } from "../../integrations/meta-ads/owner-meta-ads-vault.js";

function html(response: ServerResponse, status: number, body: string) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
  response.end(body);
}

function redirect(response: ServerResponse, result: string) {
  response.writeHead(303, { location: `/owner/meta-ads-setup?result=${encodeURIComponent(result)}`, "cache-control": "no-store" }); response.end();
}

async function form(request: IncomingMessage) {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of request) { const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); bytes += value.length;
    if (bytes > 32_768) throw new Error("OWNER_META_ADS_INPUT_TOO_LARGE"); chunks.push(value); }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function safeCode(error: unknown) {
  const value = error instanceof Error ? error.message : "";
  return /^(?:OWNER_META_ADS_[A-Z0-9_]{2,80}|ACCOUNT_INACCESSIBLE|INVALID_INPUT|NOT_CONNECTED)$/.test(value)
    ? value : "OWNER_META_ADS_CONFIGURATION_REJECTED";
}

export function ownerMetaAdsVaultHttp(input: { manager: OwnerMetaAdsReadManager | (() => Promise<OwnerMetaAdsReadManager>); publicOrigin: string;
  status?: () => Promise<{ status: OwnerMetaAdsStatus; unavailableCode: string | null }>;
  saveCredentials?: (raw: unknown) => Promise<OwnerMetaAdsStatus>;
  runMutation?: <T>(work: () => Promise<T>) => Promise<T> }) {
  const manager = () => typeof input.manager === "function" ? input.manager() : Promise.resolve(input.manager);
  const mutate = input.runMutation ?? (async <T>(work: () => Promise<T>) => work());
  return async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== "/owner/meta-ads-setup") return false;
    if (request.method === "GET") {
      const availability = input.status ? await input.status() : { status: await (await manager()).status(), unavailableCode: null };
      const status = availability.status, result = url.searchParams.get("result")?.replace(/[^A-Z0-9_]/g, "") ?? "";
      html(response, 200, `<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Owner Meta Ads READ Vault</title><style>body{font:16px system-ui;background:#0b1720;color:#eef7f7;margin:0;padding:2rem}main{max-width:720px;margin:auto}fieldset{border:1px solid #456;padding:1rem;margin:1rem 0}label{display:block;margin:.8rem 0}input{box-sizing:border-box;width:100%;padding:.7rem;background:#111f29;color:#fff;border:1px solid #567}button{padding:.7rem 1rem;margin:.4rem;background:#ef853c;border:0;font-weight:700}.warn{color:#ffd59a}.ok{color:#8fe0bd}</style><main><h1>Owner Meta Ads READ private vault</h1><p class="warn">OFF by default. This boundary permits account/campaign insights READ only. It cannot create, edit, publish or spend on ads. It is separate from the WhatsApp/WABA vault.</p>${availability.unavailableCode ? `<p class="warn">Channel unavailable: <strong>${availability.unavailableCode}</strong>. If the custom domain changed, enter the current values again and save; otherwise contact support. Existing ciphertext was retained.</p>` : ""}<p>Status: <strong>${status.configured ? "CONFIGURED" : "NOT_CONFIGURED"}</strong> / <strong>${status.state}</strong>. Active Brain binding: <strong>${status.activeBrainVerified ? "VERIFIED" : "NOT_VERIFIED"}</strong>. Write capability: <strong>DISABLED</strong>.</p>${result ? `<p class="ok">Result: ${result}</p>` : ""}<form method="post" autocomplete="off"><input type="hidden" name="action" value="save"><fieldset><legend>Public read binding</legend><label>Meta Ads App ID<input name="metaAdsAppId" inputmode="numeric" required></label><label>Business ID<input name="businessId" inputmode="numeric" required></label><label>Ad Account ID<input name="adAccountId" required></label><label>Graph API version<input name="graphApiVersion" value="v23.0" required></label><label>Expected currency<input name="expectedCurrency" value="MYR" required></label><label>Expected timezone<input name="expectedTimezone" value="Asia/Kuala_Lumpur" required></label></fieldset><fieldset><legend>Meta Ads secrets (never returned; not WABA credentials)</legend><label>Meta Ads App Secret<input name="metaAdsAppSecret" type="password" required></label><label>System User access token with ads_read<input name="systemUserAccessToken" type="password" required></label></fieldset><button type="submit">Save encrypted credentials (remain OFF)</button></form><form method="post"><input type="hidden" name="action" value="enable"><label>Type ENABLE META ADS READ<input name="confirmation" autocomplete="off" required></label><button type="submit">Enable READ-only access</button></form><form method="post"><input type="hidden" name="action" value="disable"><button type="submit">Emergency OFF</button></form></main></html>`);
      return true;
    }
    if (request.method !== "POST") { html(response, 405, "Method not allowed."); return true; }
    if (request.headers.origin !== input.publicOrigin || request.headers["sec-fetch-site"] === "cross-site") {
      html(response, 403, "Cross-origin request rejected."); return true;
    }
    try {
      const values = await form(request), action = values.get("action");
      if (action === "save") {
        const payload = Object.fromEntries(["metaAdsAppId", "businessId", "adAccountId", "graphApiVersion",
          "expectedCurrency", "expectedTimezone", "metaAdsAppSecret", "systemUserAccessToken"].map(name => [name, values.get(name) ?? ""]));
        await mutate(() => input.saveCredentials ? input.saveCredentials(payload) : manager().then(current => current.saveCredentials(payload)));
        redirect(response, "OWNER_META_ADS_VAULT_SAVED_OFF"); return true;
      }
      const current = await manager();
      if (action === "enable") {
        if (values.get("confirmation") !== "ENABLE META ADS READ") throw new Error("OWNER_META_ADS_ENABLE_CONFIRMATION_REQUIRED");
        await mutate(() => current.enableReadOnly()); redirect(response, "OWNER_META_ADS_READ_ONLY_ENABLED"); return true;
      }
      if (action === "disable") { await mutate(() => current.disable()); redirect(response, "OWNER_META_ADS_DISABLED"); return true; }
      throw new Error("OWNER_META_ADS_ACTION_INVALID");
    } catch (error) { redirect(response, safeCode(error)); return true; }
  };
}
