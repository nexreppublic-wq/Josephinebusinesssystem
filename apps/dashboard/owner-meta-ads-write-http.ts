import type { IncomingMessage, ServerResponse } from "node:http";
import { controlledWriteRejectedByMeta, controlledWriteResultCode, type ControlledWriteProposalView,
  type OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { OwnerMetaAdsStagingAdapter, ownerMetaAdsStageFailureCode } from "../../integrations/meta-ads/owner-meta-ads-staging.js";

function html(response: ServerResponse, status: number, body: string) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
  response.end(body);
}

function redirect(response: ServerResponse, result: string) {
  response.writeHead(303, { location: `/owner/meta-ads-write?result=${encodeURIComponent(result)}`, "cache-control": "no-store" });
  response.end();
}

// FIX7: a finished proposal shows its real result (VERIFIED / FAILED / UNCERTAIN / UNVERIFIED) and Meta's error, never just COMPLETED.
function stateCell(value: ControlledWriteProposalView): string {
  const outcome = value.outcome;
  if (!outcome) return escape(value.state);
  const error = outcome.platformError;
  const lines = [
    outcome.metaObjectId ? `Meta object ID: ${outcome.metaObjectId}` : null,
    outcome.errorCategory ? `Error: ${outcome.errorCategory}` : null,
    outcome.failureCode ? `Failure: ${outcome.failureCode}` : null,
    error ? `Meta HTTP ${error.httpStatus} · code ${error.code ?? "—"} · subcode ${error.errorSubcode ?? "—"}${error.type ? ` · ${error.type}` : ""}` : null,
    error ? `Meta message: ${error.message}` : null,
    error?.userTitle ? `Meta title: ${error.userTitle}` : null,
    error?.userMessage ? `Meta detail: ${error.userMessage}` : null,
  ].filter((line): line is string => line !== null);
  const verified = outcome.state === "VERIFIED" && outcome.readBackResult === "VERIFIED";
  if (outcome.state === "FAILED") {
    lines.unshift(controlledWriteRejectedByMeta({ executionState: outcome.state, errorCategory: outcome.errorCategory })
      ? "Rejected by Meta: nothing was created." : "Stopped by a local check: nothing was sent to Meta.");
  }
  return `<strong class="${verified ? "ok" : "warn"}" data-write-outcome="${escape(outcome.state)}">${escape(outcome.state)}</strong>`
    + (lines.length ? `<br><small>${lines.map(line => escape(line)).join("<br>")}</small>` : "");
}

async function form(request: IncomingMessage) {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); bytes += value.length;
    if (bytes > 16_384) throw new Error("OWNER_META_WRITE_INPUT_TOO_LARGE"); chunks.push(value);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function safeCode(error: unknown) {
  const value = error instanceof Error ? ("code" in error ? String((error as { code?: unknown }).code ?? "") : error.message) : "";
  return /^OWNER_META_(?:WRITE|STAGE|U4B)_[A-Z0-9_]{2,100}$/.test(value) ? value : ownerMetaAdsStageFailureCode(error);
}

function escape(value: unknown) {
  return String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

export function ownerMetaAdsWriteHttp(input: { manager: OwnerMetaAdsControlledWriteManager; publicOrigin: string; ownerActor: string;
  allowLegacyStage?: boolean; requireU4bProposal?: boolean }) {
  const staging = input.allowLegacyStage === false ? null
    : new OwnerMetaAdsStagingAdapter(input.manager.database, input.manager, input.ownerActor);
  return async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== "/owner/meta-ads-write") return false;
    if (request.method === "GET") {
      const status = await input.manager.status(), proposals = await input.manager.proposals({ u4bOnly: input.requireU4bProposal === true }),
        plans = staging ? await staging.eligiblePlans() : [];
      const result = url.searchParams.get("result")?.replace(/[^A-Z0-9_]/g, "") ?? "";
      const rows = proposals.length ? proposals.map(value => `<tr><td>${escape(value.action)}</td><td>${escape(value.taskId)}<details><summary>Immutable approval summary</summary><pre>${escape(JSON.stringify(value.immutableSummary, null, 2))}</pre></details></td><td>${escape(value.budgetMinorUnits === null ? "—" : `MYR ${(value.budgetMinorUnits / 100).toFixed(2)}`)}</td><td>${stateCell(value)}</td><td>${value.state === "PENDING" && value.approvalAvailable ? `<form method="post"><input type="hidden" name="action" value="approve"><input type="hidden" name="proposalId" value="${escape(value.proposalId)}"><label>Type APPROVE PAUSED META WRITE ${escape(value.proposalId)}<input name="confirmation" autocomplete="off" required></label><button type="submit">Approve and execute once</button></form>` : value.state === "PENDING" ? `<strong class="warn">${escape(value.approvalBlockCode ?? "OWNER_META_WRITE_APPROVAL_UNAVAILABLE")}</strong>` : "—"}</td></tr>`).join("") : `<tr><td colspan="5">No staged write proposals.</td></tr>`;
      const planOptions = plans.map(value => `<option value="${escape(value.taskId)}">${escape(value.campaignName)} · Task ${escape(value.taskId)} · Ads Output ${escape(value.adsOutputId)}</option>`).join("");
      const legacyStage = staging ? `<fieldset><legend>Stage from approved Ads Specialist work</legend><p>No handwritten JSON is accepted. The server re-resolves the approved Task, Ads Output, ACTIVE Brain, Meta connection and verified parent receipts.</p>${plans.length ? `<form method="post" autocomplete="off"><input type="hidden" name="action" value="stage"><label>Approved Task / Ads Output<select name="taskId" required>${planOptions}</select></label><label>Object<select name="stageAction" required><option value="CAMPAIGN_CREATE">Campaign (first)</option><option value="ADSET_CREATE">Ad Set (after verified Campaign)</option><option value="AD_CREATE">Ad (after verified Ad Set)</option></select></label><label>Name<input name="name" maxlength="255" required></label><label>Destination HTTPS URL<input name="destination" type="url" required></label><label>CTA<input name="cta" value="LEARN_MORE" required></label><label>Start time (ISO 8601)<input name="startAt" placeholder="2026-10-29T09:00:00+08:00" required></label><label>End time (ISO 8601)<input name="endAt" placeholder="2026-10-30T09:00:00+08:00" required></label><label>Campaign objective (Campaign only)<select name="objective"><option value="OUTCOME_TRAFFIC">OUTCOME_TRAFFIC</option><option value="OUTCOME_LEADS">OUTCOME_LEADS</option><option value="OUTCOME_ENGAGEMENT">OUTCOME_ENGAGEMENT</option><option value="OUTCOME_AWARENESS">OUTCOME_AWARENESS</option><option value="OUTCOME_SALES">OUTCOME_SALES</option></select></label><label>Daily budget MYR (Ad Set only; max 10.00)<input name="dailyBudgetMyr" value="10.00"></label><label>Country (Ad Set only)<input name="country" value="MY" maxlength="2"></label><label>Minimum age (Ad Set only)<input name="ageMin" inputmode="numeric" value="18"></label><label>Maximum age (Ad Set only)<input name="ageMax" inputmode="numeric" value="65"></label><label>Optimization goal (Ad Set only)<input name="optimizationGoal" value="LINK_CLICKS"></label><label>Billing event (Ad Set only)<input name="billingEvent" value="IMPRESSIONS"></label><label>Bid strategy (Ad Set only)<input name="bidStrategy" value="LOWEST_COST_WITHOUT_CAP"></label><label>Existing verified Meta Creative ID (Ad only)<input name="realCreativeId" inputmode="numeric"></label><label>Type STAGE PAUSED META &lt;ACTION&gt; &lt;TASK_ID&gt;<input name="confirmation" autocomplete="off" required></label><button type="submit">Stage immutable PAUSED proposal</button></form>` : `<p class="warn">No eligible approved Ads Setup Output is bound to the current ACTIVE Brain.</p>`}</fieldset>`
        : `<fieldset><legend>U4b contract only</legend><p class="warn">Legacy handwritten P27 staging is disabled for Student Cloud. Create and approve the bilingual immutable draft in Ad settings, then stage its six bound objects there.</p></fieldset>`;
      html(response, 200, `<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Owner Meta Ads controlled write</title><style>body{font:16px system-ui;background:#0b1720;color:#eef7f7;margin:0;padding:2rem}main{max-width:980px;margin:auto}fieldset{border:1px solid #456;padding:1rem;margin:1rem 0}label{display:block;margin:.8rem 0}input,select{box-sizing:border-box;width:100%;padding:.7rem;background:#111f29;color:#fff;border:1px solid #567}button{padding:.7rem 1rem;margin:.4rem;background:#ef853c;border:0;font-weight:700}.danger{background:#c74848;color:#fff}.warn{color:#ffd59a}.ok{color:#8fe0bd}table{border-collapse:collapse;width:100%}th,td{border:1px solid #456;padding:.6rem;vertical-align:top}</style><main><p><a href="/#/ads-center">← Owner Ads Center</a></p><h1>Owner Meta Ads controlled write</h1><p class="warn">Default OFF. Only single-use Owner-approved campaign, ad set and ad CREATE requests are allowed. Every object must remain PAUSED. Publish, activation and spend authorization are impossible through this control.</p><p>Status: <strong>${escape(status.mode)}</strong>; emergency OFF: <strong>${status.emergencyOff ? "ON" : "OFF"}</strong>; effective write capability: <strong>${status.writeCapability ? "ENABLED" : "DISABLED"}</strong>.</p><p>Daily budget ceiling: <strong>MYR ${escape(status.maximumDailyMyr)}</strong>; daily external write limit: <strong>${status.writesClaimedToday}/${status.maximumWritesPerDay}</strong>; permission evidence: <strong>${escape(status.permissionVerifiedAt ?? "NOT_VERIFIED")}</strong>.</p>${result ? `<p class="${/FAILED|UNCERTAIN|UNVERIFIED|UNKNOWN|REJECTED/.test(result) ? "warn" : "ok"}">Result: ${escape(result)}</p>` : ""}<fieldset><legend>Configure safety limits (remains OFF)</legend><form method="post"><input type="hidden" name="action" value="configure"><label>Daily budget ceiling (MYR)<input name="maximumDailyMyr" value="${escape(status.maximumDailyMyr)}" required></label><label>Daily write count limit<input name="maximumWritesPerDay" inputmode="numeric" value="${escape(status.maximumWritesPerDay)}" required></label><label>Type CONFIGURE META ADS CONTROLLED WRITE<input name="confirmation" autocomplete="off" required></label><button type="submit">Save limits and keep OFF</button></form></fieldset><fieldset><legend>Permission and enablement</legend><form method="post"><input type="hidden" name="action" value="verify"><button type="submit">Verify ads_management with one GET</button></form><form method="post"><input type="hidden" name="action" value="enable"><label>Type ENABLE PAUSED META ADS WRITE<input name="confirmation" autocomplete="off" required></label><button type="submit">Enable controlled PAUSED writes</button></form><form method="post"><input type="hidden" name="action" value="emergency-off"><button class="danger" type="submit">Emergency OFF now</button></form></fieldset>${legacyStage}<h2>Owner approval queue</h2><p>Each staged authorization expires after 14 minutes. Execution still requires its exact one-time approval below.</p><table><thead><tr><th>Action</th><th>Task</th><th>Daily budget</th><th>State</th><th>Single-use approval</th></tr></thead><tbody>${rows}</tbody></table></main></html>`);
      return true;
    }
    if (request.method !== "POST") { html(response, 405, "Method not allowed."); return true; }
    if (request.headers.origin !== input.publicOrigin || request.headers["sec-fetch-site"] === "cross-site") {
      html(response, 403, "Cross-origin request rejected."); return true;
    }
    try {
      const values = await form(request), action = values.get("action");
      if (action === "configure") {
        await input.manager.configure({ maximumDailyMyr: values.get("maximumDailyMyr") ?? "",
          maximumWritesPerDay: Number(values.get("maximumWritesPerDay")) }, values.get("confirmation") ?? "");
        redirect(response, "OWNER_META_WRITE_CONFIGURED_OFF"); return true;
      }
      if (action === "verify") {
        await input.manager.verifyAdsManagementPermission(); redirect(response, "OWNER_META_WRITE_PERMISSION_VERIFIED_OFF"); return true;
      }
      if (action === "enable") {
        await input.manager.enable(values.get("confirmation") ?? ""); redirect(response, "OWNER_META_WRITE_CONTROLLED_ENABLED"); return true;
      }
      if (action === "emergency-off") {
        await input.manager.emergencyOff(); redirect(response, "OWNER_META_WRITE_EMERGENCY_OFF"); return true;
      }
      if (action === "stage") {
        if (!staging) throw new Error("OWNER_META_U4B_LEGACY_STAGE_PROHIBITED");
        const stageAction = values.get("stageAction") ?? "";
        if (!["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"].includes(stageAction)) throw new Error("OWNER_META_STAGE_ACTION_INVALID");
        await staging.stage({ action: stageAction as "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE",
          taskId: values.get("taskId") ?? "", confirmation: values.get("confirmation") ?? "",
          name: values.get("name") ?? "", destination: values.get("destination") ?? "", cta: values.get("cta") ?? "",
          startAt: values.get("startAt") ?? "", endAt: values.get("endAt") ?? "", objective: values.get("objective") ?? "",
          dailyBudgetMyr: values.get("dailyBudgetMyr") ?? "", country: values.get("country") ?? "",
          ageMin: Number(values.get("ageMin")), ageMax: Number(values.get("ageMax")),
          optimizationGoal: values.get("optimizationGoal") ?? "", billingEvent: values.get("billingEvent") ?? "",
          bidStrategy: values.get("bidStrategy") ?? "", realCreativeId: values.get("realCreativeId") ?? "" });
        redirect(response, "OWNER_META_STAGE_PROPOSAL_CREATED"); return true;
      }
      if (action === "approve") {
        const proposalId = values.get("proposalId") ?? "";
        if (input.requireU4bProposal) await input.manager.assertU4bProposal(proposalId);
        // FIX7: report what Meta actually did; a rejected or unconfirmed write is never shown as executed.
        const receipt = await input.manager.approveAndExecute(proposalId, values.get("confirmation") ?? "", input.ownerActor);
        redirect(response, controlledWriteResultCode(receipt)); return true;
      }
      throw new Error("OWNER_META_WRITE_ACTION_INVALID");
    } catch (error) { redirect(response, safeCode(error)); return true; }
  };
}
