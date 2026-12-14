import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";

import type { OwnerChannelVaultStatus } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";

function page(response: ServerResponse, status: number, body: string) {
  const rendered = body.replace(
    '<label>Connection ID<input name="connectionId" required></label>',
    `<input type="hidden" name="connectionId" value="${randomUUID()}"><p class="meta">Connection identity is created automatically for this student.</p>`,
  );
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "same-origin",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(rendered);
}

function redirect(response: ServerResponse, code: string) {
  response.writeHead(303, {
    location: `/owner/channel-setup?result=${encodeURIComponent(code)}`,
    "cache-control": "no-store",
  });
  response.end();
}

async function form(
  request: IncomingMessage,
  limit = 16_384,
): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += value.length;
    if (bytes > limit) throw new Error("OWNER_CHANNEL_INPUT_TOO_LARGE");
    chunks.push(value);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function safeCode(error: unknown): string {
  const candidate = error instanceof Error ? error.message : "";
  return /^OWNER_CHANNEL_[A-Z0-9_]{2,80}$/.test(candidate)
    ? candidate
    : "OWNER_CHANNEL_CONFIGURATION_REJECTED";
}

type BudgetView = { day: string; hardLimitUsd: number; dailyLimitUsd?: number; spentUsd: number; halted: boolean; noticeCode: string | null };

function html(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

const MODE_LABEL: Record<string, string> = {
  OFF: "关闭 OFF", RECEIVE_ONLY: "仅接收 Receive only", CONTROLLED_HUMAN: "受控真人 Controlled Human",
  CONTROLLED_AI: "受控 AI Controlled AI", ALL_AI: "全部客户 AI All customers AI",
};
const AUDIENCE_LABEL: Record<string, string> = { NONE: "无 None", EXACT: "一个测试号码 One exact number", ALL: "全部客户 All customers" };
// Fixed result codes only; anything else is shown as its code.
const RESULT_LABEL: Record<string, string> = {
  OWNER_CHANNEL_VAULT_SAVED_OFF: "凭证已加密保存，渠道仍是关闭。",
  OWNER_CHANNEL_ACCESS_TOKEN_ROTATED_OFF: "Access Token 已更换，渠道仍是关闭。",
  OWNER_CHANNEL_BINDING_CREATED_OFF: "Meta 所有权已验证，绑定已建立，渠道仍是关闭。",
  OWNER_CHANNEL_BINDING_EXACT_MATCH_OFF: "绑定与 Meta 一致，渠道仍是关闭。",
  OWNER_CHANNEL_BINDING_RECONFIGURED_OFF: "绑定已重新设定，渠道仍是关闭。",
  OWNER_CHANNEL_BINDING_ADOPTED_OFF: "已接回原来的绑定（重新保存凭证后），渠道仍是关闭。",
  OWNER_CHANNEL_RECEIVE_ONLY_ENABLED: "已启用仅接收。现在可以到 Meta 后台验证 Webhook（步骤 4）。",
  OWNER_CHANNEL_CONTROLLED_HUMAN_ENABLED: "已启用受控真人模式。",
  OWNER_CHANNEL_CONTROLLED_AI_ENABLED: "已启用受控 AI（只回复一个测试号码）。",
  OWNER_CHANNEL_ALL_AI_ENABLED: "已启用全部客户 AI。",
  OWNER_CHANNEL_DAILY_AI_BUDGET_SAVED: "每日 AI 预算已保存。",
  OWNER_CHANNEL_DAILY_AI_BUDGET_INVALID: "预算要在 USD 0.50 到 2.00 之间（到分）。",
  OWNER_CHANNEL_BUDGET_RECOVERED_VERIFIED_NO_HTTP: "预算已恢复。",
  OWNER_CHANNEL_DISABLED: "已紧急关闭（Emergency OFF）。",
  OWNER_CHANNEL_META_RETRY_LATER: "暂时连不上 Meta（网络、逾时或 Meta 服务错误），不是权限问题。没有建立绑定，请稍后再按一次。",
};

function settingsPage(input: {
  status: OwnerChannelVaultStatus;
  unavailableCode: string | null;
  recoveryGuide: string;
  budget: BudgetView | null;
  budgetCode: string | null;
  result: string | null;
  publicOrigin: string;
}): string {
  const { status, budget } = input;
  const ids = status.publicIdentifiers;
  const callbackUrl = `${input.publicOrigin}/webhooks/whatsapp`;
  const limit = budget ? budget.dailyLimitUsd ?? budget.hardLimitUsd : null;
  const field = (label: string, name: string, value = "", attributes = "") =>
    `<label>${label}<input name="${name}"${value ? ` value="${html(value)}"` : ""} ${attributes}required></label>`;
  const result = input.result ? input.result.replace(/[^A-Z0-9_]/g, "") : null;
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WhatsApp 设定 · WABA Settings</title><style>body{font:16px system-ui;background:#0b1720;color:#eef7f7;margin:0;padding:2rem 1rem}main{max-width:720px;margin:auto}h2{margin-top:2rem;border-top:1px solid #345;padding-top:1.2rem}fieldset{border:1px solid #456;padding:1rem;margin:1rem 0}label{display:block;margin:.8rem 0}small,.hint{color:#a9c1c8}input{box-sizing:border-box;width:100%;padding:.7rem;background:#111f29;color:#fff;border:1px solid #567}.check{display:flex;align-items:center;gap:.6rem}.check input[type=checkbox]{width:auto;margin:0;flex:0 0 auto}button{padding:.7rem 1rem;margin:.4rem 0;background:#ef853c;border:0;font-weight:700}table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #234;padding:.45rem .3rem;vertical-align:top}td:first-child{color:#a9c1c8;width:42%}code{background:#111f29;padding:.1rem .3rem;word-break:break-all}ol li{margin:.35rem 0}.warn{color:#ffd59a}.ok{color:#8fe0bd}a{color:#8fd8ff}</style><main>
<h1>WhatsApp 设定 <small>Student Owner Meta / WABA private vault</small></h1>
<p><a href="/#/settings">← 返回设定 Settings</a> · <a href="/#/sales-center">销售中心 · 收件箱 Sales Center Inbox</a> · <a href="/owner/meta-ads-setup">Meta Ads READ setup</a> · <a href="/owner/meta-ads-write">Controlled Meta Ads Write</a></p>
<p class="warn">默认关闭。保存凭证不会启用接收、AI 回复、真人发送或任何外发。OFF by default. Saving never enables reception, AI replies, human sends, Meta Ads actions, or outbound WhatsApp.</p>
${input.unavailableCode ? `<p class="warn">渠道不可用 Channel unavailable: <strong>${input.unavailableCode}</strong>. ${input.recoveryGuide} Existing ciphertext was retained.</p>` : ""}
${result ? `<p class="ok">结果 Result: ${result}${RESULT_LABEL[result] ? ` · ${RESULT_LABEL[result]}` : ""}</p>` : ""}
<h2>现况 Status</h2><table>
<tr><td>凭证 Credentials</td><td><strong>${status.configured ? "CONFIGURED" : "NOT_CONFIGURED"}</strong> / <strong>${status.state}</strong> · ${html(MODE_LABEL[status.state] ?? status.state)}</td></tr>
<tr><td>受众 Audience</td><td><strong>${status.audience}</strong> · ${html(AUDIENCE_LABEL[status.audience] ?? status.audience)}</td></tr>
<tr><td>受控测试号码 Controlled recipient</td><td><strong>${status.controlledRecipientConfigured ? "CONFIGURED" : "NOT_CONFIGURED"}</strong>（号码不会显示 the number is never shown）</td></tr>
<tr><td>Phone Number ID / WABA ID</td><td>${ids ? `${html(ids.phoneNumberId)} / ${html(ids.wabaId)}` : "—"}</td></tr>
<tr><td>Webhook Callback URL（填到 Meta）</td><td><code>${html(callbackUrl)}</code></td></tr>
<tr><td>今日 AI 预算 Daily AI budget</td><td>${budget ? `USD ${budget.spentUsd.toFixed(6)} / ${Number(limit).toFixed(2)} (Asia/Singapore). AI budget gate: <strong>${budget.halted ? "STOPPED" : "READY"}</strong>${budget.noticeCode ? ` / <strong>${budget.noticeCode}</strong>` : ""}.` : `<span class="warn">Budget unavailable: <strong>${input.budgetCode ?? "OWNER_WABA_DAILY_AI_LEDGER_INVALID"}</strong>. AI replies stay stopped; save a daily budget (step 8) to repair the limit file.</span>`}</td></tr>
</table>
<p class="hint">顺序：1 保存凭证 → 2 验证所有权并绑定 → 3 启用仅接收 → 4 在 Meta 验证 Webhook 并订阅 → 5 受控真人 → 6 受控 AI → 7 全部客户 AI。每一步都只能往前一步；出问题随时按最下面的 Emergency OFF。</p>

<h2>步骤 1 · 保存凭证（保持关闭）Save credentials</h2>
<p class="hint">这些值都在你自己的 Meta 后台：App ID 与 App Secret 在「App 设置 › 基本」；Business Account ID 在「企业设置 › 企业信息」；WABA ID 与 Phone Number ID 在「WhatsApp › API 设置」。Access Token 请用本系统专用 System User 的 Token（只需要 whatsapp_business_management、whatsapp_business_messaging 两个权限）。Verify Token 由你自己设定一串随机文字，步骤 4 要在 Meta 填同一串。</p>
<form method="post" autocomplete="off"><input type="hidden" name="action" value="save"><fieldset><legend>Public binding</legend><label>Connection ID<input name="connectionId" required></label>${field("Meta App ID", "metaAppId", ids?.metaAppId)}${field("Business Account ID", "businessAccountId", ids?.businessAccountId)}${field("WABA ID", "wabaId", ids?.wabaId)}${field("Phone Number ID", "phoneNumberId", ids?.phoneNumberId)}${field("Graph API version", "graphApiVersion", ids?.graphApiVersion ?? "v23.0")}${field("Webhook public URL", "webhookPublicUrl", callbackUrl)}</fieldset><fieldset><legend>Secrets (never returned)</legend><label>Meta App Secret<input name="metaAppSecret" type="password" required></label><label>WhatsApp access token<input name="accessToken" type="password" required></label><label>Webhook verify token<input name="webhookVerifyToken" type="password" required></label></fieldset><button type="submit">Save encrypted credentials (remain OFF)</button></form>
<details><summary>只更换 Access Token（Token 到期前）Rotate the access token</summary><form method="post" autocomplete="off"><input type="hidden" name="action" value="rotate-access-token"><fieldset><legend>Access token only</legend><label>New WhatsApp access token<input name="accessToken" type="password" required></label><label>Type ROTATE OWNER WABA ACCESS TOKEN<input name="confirmation" autocomplete="off" required></label></fieldset><button type="submit">Rotate access token only (remain OFF)</button></form></details>

<h2>步骤 2 · 验证 Meta 所有权并建立绑定 Verify ownership</h2>
<p class="hint">系统会用你的 Token 向 Meta 只读核对这些号码真的属于你的 WABA，然后建立绑定。渠道仍是关闭。</p>
<form method="post" autocomplete="off"><input type="hidden" name="action" value="create-binding"><label class="check"><input type="checkbox" name="metaOwnershipApproved" value="YES" required><span>Verify current Meta ownership before insert-only binding</span></label><label>Type CREATE OWNER WABA BINDING<input name="confirmation" autocomplete="off" required></label><button type="submit">Verify Meta ownership and create missing binding (remain OFF)</button></form>

<h2>步骤 3 · 启用仅接收 Receive only</h2>
<p class="hint">只把客户消息存进来，AI 与外发都关闭。渠道关闭时 Webhook 一律拒绝，所以一定要先做这一步，再到 Meta 验证 Webhook。</p>
<form method="post"><input type="hidden" name="action" value="enable"><label>Type ENABLE RECEIVE ONLY<input name="confirmation" required></label><button type="submit">Enable receive-only</button></form>

<h2>步骤 4 · 在 Meta 验证 Webhook 并订阅 Meta webhook and subscription</h2>
<p class="hint">这一步在 Meta 后台做，本页不会替你呼叫 Meta。</p><ol>
<li>Meta App 后台 › WhatsApp › 配置（Configuration）› Webhook：Callback URL 填 <code>${html(callbackUrl)}</code>，Verify Token 填步骤 1 的同一串，按「验证并保存」。</li>
<li>Webhook 字段只订阅 <code>messages</code>。</li>
<li>把这个 App 订阅到你的 WABA（只做一次）：用同一个 System User Token 送 <code>POST https://graph.facebook.com/${html(ids?.graphApiVersion ?? "v23.0")}/${html(ids?.wabaId ?? "{WABA-ID}")}/subscribed_apps</code>（可用 Graph API Explorer）。回 <code>{"success":true}</code> 才算完成；没做这一步，Meta 不会把客户消息送过来。</li>
<li>用你自己的手机传一则消息给这个号码，到 <a href="/#/sales-center">销售中心</a> 的 WhatsApp 收件箱确认收到了。</li></ol>

<h2>步骤 5 · 受控真人 Controlled Human</h2>
<p class="hint">只允许你在收件箱回复一个测试号码，AI 仍关闭。</p>
<form method="post" autocomplete="off"><input type="hidden" name="action" value="enable-controlled-human"><label>One exact Owner-approved test recipient<input name="allowedRecipientWaId" inputmode="numeric" autocomplete="off" required></label><label>Type ENABLE CONTROLLED HUMAN<input name="confirmation" autocomplete="off" required></label><button type="submit">Enable controlled Human mode (AI stays OFF)</button></form>

<h2>步骤 6 · 受控 AI Controlled AI</h2>
<p class="hint">AI 销售顾问只回复一个测试号码。需要 Company Brain 已启用、OpenAI 已连接。</p>
<form method="post" autocomplete="off"><input type="hidden" name="action" value="enable-controlled-ai"><label>One exact Owner-approved AI test recipient<input name="allowedRecipientWaId" inputmode="numeric" autocomplete="off" required></label><label>Type ENABLE CONTROLLED AI<input name="confirmation" autocomplete="off" required></label><button type="submit">Enable controlled AI Auto (Sales Consultant / Luna)</button></form>

<h2>步骤 7 · 全部客户 AI All customers AI</h2>
<form method="post" autocomplete="off"><input type="hidden" name="action" value="enable-all-ai"><p class="warn">Only from CONTROLLED_AI: first enable controlled AI Auto for one exact recipient and pass that UAT.（只能从受控 AI 进入：先用一个测试号码完成测试。）</p><label class="check"><input type="checkbox" name="controlledUatPassed" value="YES" required><span>Single-recipient UAT has passed</span></label><label>Type ENABLE ALL CUSTOMERS AI<input name="confirmation" autocomplete="off" required></label><button type="submit">Enable all-customer AI Auto (daily budget hard stop)</button></form>

<h2>步骤 8 · 每日 AI 预算 Daily AI budget</h2>
<p class="hint">每天（新加坡时间）AI 回复花费的上限，USD 0.50 到 2.00。每次 AI 回复会先预留最多 USD 0.25，实际花费通常少很多。到上限后 AI 当天停止回复，真人仍可在收件箱回复；改预算不会解除当天已经发生的停止。</p>
<form method="post" autocomplete="off"><input type="hidden" name="action" value="set-budget"><label>Daily AI budget (USD 0.50–2.00)<input name="dailyLimitUsd" type="number" min="0.50" max="2.00" step="0.01"${limit !== null ? ` value="${Number(limit).toFixed(2)}"` : ""} required></label><button type="submit">Save daily AI budget</button></form>
${budget?.halted && budget.noticeCode === "OWNER_WABA_DAILY_AI_USAGE_UNKNOWN" ? `<form method="post" autocomplete="off"><input type="hidden" name="action" value="recover-budget"><input type="hidden" name="day" value="${budget.day}"><input type="hidden" name="spentUsd" value="${budget.spentUsd}"><fieldset><legend>Owner-approved one-time budget recovery</legend><label class="check"><input type="checkbox" name="noProviderHttpVerified" value="YES" required><span>Owner has verified that the stopped event made no Provider HTTP request</span></label><label>Type RECOVER OWNER WABA AI BUDGET<input name="confirmation" autocomplete="off" required></label></fieldset><button type="submit">Recover this verified no-HTTP ledger stop</button></form>` : ""}

<h2>步骤 9 · 回复规则 Reply rule</h2>
<p class="hint">AI 自动回复、人工审批每则草稿、或关闭自动回复，都在 <a href="/#/sales-center">销售中心</a> 的 WhatsApp 收件箱设定。重启系统不会改掉你选的规则。</p>

<h2>紧急关闭 Emergency OFF</h2>
<p class="hint">立刻停止接收、AI 与外发，回复规则改为 OFF。之后要重新从步骤 3 开始启用。</p>
<form method="post"><input type="hidden" name="action" value="disable"><button type="submit">Emergency OFF</button></form></main></html>`;
}

export function ownerChannelVaultHttp(input: {
  status: () => Promise<{ status: OwnerChannelVaultStatus; unavailableCode: string | null }>;
  publicOrigin: string;
  enableReceiveOnly: () => Promise<void>;
  enableControlledHuman: (allowedRecipientWaId: string) => Promise<void>;
  enableControlledAi: (allowedRecipientWaId: string) => Promise<void>;
  enableAllCustomersAi: () => Promise<void>;
  budgetStatus: () => Promise<{
    day: string;
    hardLimitUsd: number;
    dailyLimitUsd?: number;
    spentUsd: number;
    halted: boolean;
    noticeCode: string | null;
  }>;
  recoverBudgetVerifiedNoHttp: (input: {
    day: string;
    spentUsd: number;
  }) => Promise<unknown>;
  /** Student daily AI budget, USD 0.50-2.00 (never above the USD 2 hard cap). */
  setDailyAiBudget: (limitUsd: number) => Promise<unknown>;
  createOwnerBinding: () => Promise<{ outcome: "CREATED" | "EXACT_MATCH" | "RECONFIGURED" | "ADOPTED" }>;
  disable: () => Promise<void>;
  saveCredentials: (raw: unknown) => Promise<void>;
  rotateAccessToken: (raw: unknown) => Promise<void>;
}) {
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    if (url.pathname !== "/owner/channel-setup") return false;
    if (request.method === "GET") {
      const availability = await input.status();
      const status = availability.status;
      let budget: BudgetView | null = null, budgetCode: string | null = null;
      try { budget = await input.budgetStatus(); }
      catch (error) {
        const candidate = error instanceof Error ? error.message : "";
        budgetCode = /^OWNER_WABA_[A-Z0-9_]{2,80}$/.test(candidate) ? candidate : "OWNER_WABA_DAILY_AI_BUDGET_UNAVAILABLE";
      }
      const result = url.searchParams.get("result");
      const recoveryGuide = availability.unavailableCode === "OWNER_CHANNEL_RUNTIME_START_FAILED_EMERGENCY_OFF_AVAILABLE"
        ? "The optional WhatsApp runtime did not start. The main system remains available. Use Emergency OFF; do not re-enter or expose secrets."
        : availability.unavailableCode === "OWNER_CHANNEL_DOMAIN_CHANGED_RECONFIGURE_REQUIRED"
          ? "The public domain changed. Re-enter the current values and save; the channel remains OFF until separately enabled."
          : "The Vault or binding needs support review. Do not rotate, overwrite, or expose secrets; capture only this fixed error code for the instructor.";
      page(response, 200, settingsPage({ status, unavailableCode: availability.unavailableCode, recoveryGuide,
        budget, budgetCode, result, publicOrigin: input.publicOrigin }));
      return true;
    }
    if (request.method !== "POST") {
      page(response, 405, "Method not allowed.");
      return true;
    }
    if (
      request.headers.origin !== input.publicOrigin ||
      request.headers["sec-fetch-site"] === "cross-site"
    ) {
      page(response, 403, "Cross-origin request rejected.");
      return true;
    }
    try {
      const values = await form(request);
      const action = values.get("action");
      if (action === "save") {
        await input.saveCredentials(
          Object.fromEntries(
            [
              "connectionId",
              "metaAppId",
              "businessAccountId",
              "wabaId",
              "phoneNumberId",
              "graphApiVersion",
              "webhookPublicUrl",
              "metaAppSecret",
              "accessToken",
              "webhookVerifyToken",
            ].map((name) => [
              name,
              name === "connectionId"
                ? values.get(name)?.trim() || randomUUID()
                : (values.get(name) ?? ""),
            ]),
          ),
        );
        redirect(response, "OWNER_CHANNEL_VAULT_SAVED_OFF");
        return true;
      }
      if (action === "rotate-access-token") {
        if (values.get("confirmation") !== "ROTATE OWNER WABA ACCESS TOKEN") {
          throw new Error("OWNER_CHANNEL_TOKEN_ROTATION_CONFIRMATION_REQUIRED");
        }
        await input.rotateAccessToken({
          accessToken: values.get("accessToken") ?? "",
        });
        redirect(response, "OWNER_CHANNEL_ACCESS_TOKEN_ROTATED_OFF");
        return true;
      }
      if (action === "enable") {
        if (values.get("confirmation") !== "ENABLE RECEIVE ONLY")
          throw new Error("OWNER_CHANNEL_ENABLE_CONFIRMATION_REQUIRED");
        await input.enableReceiveOnly();
        redirect(response, "OWNER_CHANNEL_RECEIVE_ONLY_ENABLED");
        return true;
      }
      if (action === "create-binding") {
        if (
          values.get("metaOwnershipApproved") !== "YES" ||
          values.get("confirmation") !== "CREATE OWNER WABA BINDING"
        ) {
          throw new Error("OWNER_CHANNEL_BINDING_CONFIRMATION_REQUIRED");
        }
        const result = await input.createOwnerBinding();
        redirect(response, result.outcome === "CREATED" ? "OWNER_CHANNEL_BINDING_CREATED_OFF"
          : result.outcome === "RECONFIGURED" ? "OWNER_CHANNEL_BINDING_RECONFIGURED_OFF"
          : result.outcome === "ADOPTED" ? "OWNER_CHANNEL_BINDING_ADOPTED_OFF"
          : "OWNER_CHANNEL_BINDING_EXACT_MATCH_OFF");
        return true;
      }
      if (action === "enable-controlled-human") {
        if (values.get("confirmation") !== "ENABLE CONTROLLED HUMAN") {
          throw new Error("OWNER_CHANNEL_CONTROLLED_CONFIRMATION_REQUIRED");
        }
        await input.enableControlledHuman(
          values.get("allowedRecipientWaId") ?? "",
        );
        redirect(response, "OWNER_CHANNEL_CONTROLLED_HUMAN_ENABLED");
        return true;
      }
      if (action === "enable-controlled-ai") {
        if (values.get("confirmation") !== "ENABLE CONTROLLED AI") {
          throw new Error("OWNER_CHANNEL_AI_CONFIRMATION_REQUIRED");
        }
        await input.enableControlledAi(
          values.get("allowedRecipientWaId") ?? "",
        );
        redirect(response, "OWNER_CHANNEL_CONTROLLED_AI_ENABLED");
        return true;
      }
      if (action === "enable-all-ai") {
        if (
          values.get("controlledUatPassed") !== "YES" ||
          values.get("confirmation") !== "ENABLE ALL CUSTOMERS AI"
        ) {
          throw new Error("OWNER_CHANNEL_ALL_CONFIRMATION_REQUIRED");
        }
        await input.enableAllCustomersAi();
        redirect(response, "OWNER_CHANNEL_ALL_AI_ENABLED");
        return true;
      }
      if (action === "set-budget") {
        const raw = (values.get("dailyLimitUsd") ?? "").trim();
        const limitUsd = /^\d{1,2}(\.\d{1,2})?$/.test(raw) ? Number(raw) : Number.NaN;
        if (!(limitUsd >= 0.5 && limitUsd <= 2)) throw new Error("OWNER_CHANNEL_DAILY_AI_BUDGET_INVALID");
        try { await input.setDailyAiBudget(limitUsd); }
        catch { throw new Error("OWNER_CHANNEL_DAILY_AI_BUDGET_INVALID"); }
        redirect(response, "OWNER_CHANNEL_DAILY_AI_BUDGET_SAVED");
        return true;
      }
      if (action === "recover-budget") {
        if (
          values.get("noProviderHttpVerified") !== "YES" ||
          values.get("confirmation") !== "RECOVER OWNER WABA AI BUDGET"
        ) {
          throw new Error(
            "OWNER_CHANNEL_BUDGET_RECOVERY_CONFIRMATION_REQUIRED",
          );
        }
        const spentUsd = Number(values.get("spentUsd"));
        await input.recoverBudgetVerifiedNoHttp({
          day: values.get("day") ?? "",
          spentUsd,
        });
        redirect(response, "OWNER_CHANNEL_BUDGET_RECOVERED_VERIFIED_NO_HTTP");
        return true;
      }
      if (action === "disable") {
        await input.disable();
        redirect(response, "OWNER_CHANNEL_DISABLED");
        return true;
      }
      throw new Error("OWNER_CHANNEL_ACTION_INVALID");
    } catch (error) {
      redirect(response, safeCode(error));
      return true;
    }
  };
}
