import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { ownerChannelVaultHttp } from "../../apps/dashboard/owner-channel-vault-http.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";

const origin = "https://owner-green.example.test";

function request(method: string, body = "", headers: Record<string, string> = {}): IncomingMessage {
  const stream = Readable.from(body ? [Buffer.from(body)] : []);
  return Object.assign(stream, { method, url: "/owner/channel-setup", headers }) as unknown as IncomingMessage;
}

function response() {
  let status = 0;
  let body = "";
  const headers: Record<string, string> = {};
  const value: any = {
    headersSent: false,
    writeHead(nextStatus: number, nextHeaders?: Record<string, string>) {
      status = nextStatus;
      Object.assign(headers, nextHeaders ?? {});
      this.headersSent = true;
      return this;
    },
    end(chunk?: unknown) { if (chunk !== undefined) body += String(chunk); },
  };
  return { value: value as ServerResponse, result: () => ({ status, body, headers }) };
}

test("Owner channel private setup never echoes secrets and requires exact same-origin POST", async () => {
  const root = await mkdtemp(join(process.cwd(), ".p2-owner-channel-http-"));
  try {
    const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
    let saves = 0;
    let enables = 0;
    let controlledRecipient: string | null = null;
    let aiRecipient: string | null = null;
    let allEnables = 0;
    let bindingCreates = 0;
    let tokenRotations = 0;
    let budgetRecoveries = 0;
    let budgetHalted = false;
    let disables = 0;
    const budgetLimits: number[] = [];
    const route = ownerChannelVaultHttp({
      status: async () => ({ status: await vault.status(), unavailableCode: null }),
      publicOrigin: origin,
      saveCredentials: async raw => { saves += 1; await vault.save(raw); },
      rotateAccessToken: async raw => { tokenRotations += 1; await vault.rotateAccessToken(raw); },
      enableReceiveOnly: async () => { enables += 1; await vault.setState("RECEIVE_ONLY"); },
      enableControlledHuman: async recipient => { controlledRecipient = recipient;
        await vault.setState("CONTROLLED_HUMAN", recipient); },
      enableControlledAi: async recipient => { aiRecipient = recipient;
        await vault.setState("CONTROLLED_AI", recipient); },
      enableAllCustomersAi: async () => { allEnables += 1; await vault.setState("ALL_AI"); },
      budgetStatus: async () => ({ day:"2026-10-27",hardLimitUsd: 2, spentUsd: 0, halted: budgetHalted,
        noticeCode: budgetHalted ? "OWNER_WABA_DAILY_AI_USAGE_UNKNOWN" : null }),
      recoverBudgetVerifiedNoHttp: async () => { budgetRecoveries += 1; },
      setDailyAiBudget: async limitUsd => { budgetLimits.push(limitUsd); },
      createOwnerBinding: async () => { bindingCreates += 1; return { outcome: "CREATED" }; },
      disable: async () => { disables += 1; await vault.setState("OFF"); },
    });
    const secretValues = {
      metaAppSecret: "synthetic-meta-secret-private-123",
      accessToken: "synthetic-access-token-private-123",
      webhookVerifyToken: "synthetic-verify-token-private-123",
    };
    const values = new URLSearchParams({
      action: "save",
      connectionId: randomUUID(),
      metaAppId: "10001",
      businessAccountId: "20001",
      wabaId: "30001",
      phoneNumberId: "40001",
      graphApiVersion: "v99.0",
      webhookPublicUrl: `${origin}/webhooks/whatsapp`,
      ...secretValues,
    }).toString();

    const rejected = response();
    assert.equal(await route(request("POST", values), rejected.value, new URL(`${origin}/owner/channel-setup`)), true);
    assert.equal(rejected.result().status, 403);
    assert.equal(saves, 0);

    const saved = response();
    assert.equal(await route(request("POST", values, { origin, "sec-fetch-site": "same-origin" }), saved.value,
      new URL(`${origin}/owner/channel-setup`)), true);
    assert.equal(saved.result().status, 303);
    assert.equal(saves, 1);
    assert.equal((await vault.status()).state, "OFF");

    const wrongRotation = response();
    await route(request("POST", "action=rotate-access-token&accessToken=synthetic-rotated-token-private-123&confirmation=WRONG",
      { origin, "sec-fetch-site": "same-origin" }), wrongRotation.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(tokenRotations, 0);
    assert.match(String(wrongRotation.result().headers.location), /OWNER_CHANNEL_TOKEN_ROTATION_CONFIRMATION_REQUIRED/);

    const crossOriginRotation = response();
    await route(request("POST", "action=rotate-access-token&accessToken=synthetic-rotated-token-private-123&confirmation=ROTATE+OWNER+WABA+ACCESS+TOKEN",
      { origin: "https://other.example.test", "sec-fetch-site": "cross-site" }), crossOriginRotation.value,
      new URL(`${origin}/owner/channel-setup`));
    assert.equal(crossOriginRotation.result().status, 403);
    assert.equal(tokenRotations, 0);

    const rotated = response();
    await route(request("POST", "action=rotate-access-token&accessToken=synthetic-rotated-token-private-123&confirmation=ROTATE+OWNER+WABA+ACCESS+TOKEN",
      { origin, "sec-fetch-site": "same-origin" }), rotated.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(tokenRotations, 1);
    assert.match(String(rotated.result().headers.location), /OWNER_CHANNEL_ACCESS_TOKEN_ROTATED_OFF/);
    assert.equal((await vault.configuration()).config.accessToken, "synthetic-rotated-token-private-123");

    const crossOriginBinding = response();
    await route(request("POST", "action=create-binding&metaOwnershipApproved=YES&confirmation=CREATE+OWNER+WABA+BINDING",
      { origin: "https://other.example.test", "sec-fetch-site": "cross-site" }), crossOriginBinding.value,
      new URL(`${origin}/owner/channel-setup`));
    assert.equal(crossOriginBinding.result().status, 403);
    assert.equal(bindingCreates, 0);

    const wrongBindingPhrase = response();
    await route(request("POST", "action=create-binding&metaOwnershipApproved=YES&confirmation=WRONG",
      { origin, "sec-fetch-site": "same-origin" }), wrongBindingPhrase.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(bindingCreates, 0);

    const binding = response();
    await route(request("POST", "action=create-binding&metaOwnershipApproved=YES&confirmation=CREATE+OWNER+WABA+BINDING",
      { origin, "sec-fetch-site": "same-origin" }), binding.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(bindingCreates, 1);

    const viewed = response();
    assert.equal(await route(request("GET"), viewed.value, new URL(`${origin}/owner/channel-setup`)), true);
    assert.equal(viewed.result().status, 200);
    for (const secret of Object.values(secretValues)) assert.equal(viewed.result().body.includes(secret), false);
    assert.equal(viewed.result().body.includes('value="synthetic'), false);
    // The all-customer form states the code's order: ALL_AI is reachable only from CONTROLLED_AI.
    assert.match(viewed.result().body, /value="enable-all-ai"><p class="warn">Only from CONTROLLED_AI:/);
    assert.match(viewed.result().body, /class="check"><input type="checkbox"[^>]*><span>Verify current Meta ownership/);
    assert.match(viewed.result().body, /\.check input\[type=checkbox\]\{width:auto/);
    // Full settings page: ordered steps, the Callback URL to paste into Meta, subscribed_apps, budget and reply rule.
    const page = viewed.result().body;
    for (const step of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.match(page, new RegExp(`步骤 ${step} · `));
    assert.match(page, /<code>https:\/\/owner-green\.example\.test\/webhooks\/whatsapp<\/code>/);
    assert.match(page, /\/30001\/subscribed_apps/);
    assert.ok(page.indexOf("步骤 3 · ") < page.indexOf("步骤 4 · "), "Receive only comes before the Meta webhook check");
    assert.match(page, /name="dailyLimitUsd" type="number" min="0.50" max="2.00" step="0.01" value="2.00"/);
    assert.match(page, /name="phoneNumberId" value="40001"/);
    assert.match(page, /href="\/#\/sales-center"/);
    assert.doesNotMatch(page, /environment|环境变量/i);

    for (const bad of ["2.01", "0.49", "abc", "1.005", ""]) {
      const rejectedBudget = response();
      await route(request("POST", `action=set-budget&dailyLimitUsd=${encodeURIComponent(bad)}`, { origin, "sec-fetch-site": "same-origin" }),
        rejectedBudget.value, new URL(`${origin}/owner/channel-setup`));
      assert.match(String(rejectedBudget.result().headers.location), /OWNER_CHANNEL_DAILY_AI_BUDGET_INVALID/, bad);
    }
    const crossOriginBudget = response();
    await route(request("POST", "action=set-budget&dailyLimitUsd=1.50", { origin: "https://attacker.example.test" }),
      crossOriginBudget.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(crossOriginBudget.result().status, 403);
    assert.deepEqual(budgetLimits, []);
    const savedBudget = response();
    await route(request("POST", "action=set-budget&dailyLimitUsd=1.50", { origin, "sec-fetch-site": "same-origin" }),
      savedBudget.value, new URL(`${origin}/owner/channel-setup`));
    assert.match(String(savedBudget.result().headers.location), /OWNER_CHANNEL_DAILY_AI_BUDGET_SAVED/);
    assert.deepEqual(budgetLimits, [1.5]);

    budgetHalted = true;
    const haltedView = response();
    await route(request("GET"), haltedView.value, new URL(`${origin}/owner/channel-setup`));
    assert.match(haltedView.result().body, /RECOVER OWNER WABA AI BUDGET/);
    assert.match(haltedView.result().body, /verified that the stopped event made no Provider HTTP request/);

    const wrongBudgetRecovery = response();
    await route(request("POST", "action=recover-budget&day=2026-10-27&spentUsd=0&noProviderHttpVerified=YES&confirmation=WRONG",
      { origin, "sec-fetch-site": "same-origin" }), wrongBudgetRecovery.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(budgetRecoveries, 0);
    assert.match(String(wrongBudgetRecovery.result().headers.location), /OWNER_CHANNEL_BUDGET_RECOVERY_CONFIRMATION_REQUIRED/);

    const budgetRecovery = response();
    await route(request("POST", "action=recover-budget&day=2026-10-27&spentUsd=0&noProviderHttpVerified=YES&confirmation=RECOVER+OWNER+WABA+AI+BUDGET",
      { origin, "sec-fetch-site": "same-origin" }), budgetRecovery.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(budgetRecoveries, 1);
    assert.match(String(budgetRecovery.result().headers.location), /OWNER_CHANNEL_BUDGET_RECOVERED_VERIFIED_NO_HTTP/);

    const wrongConfirmation = response();
    await route(request("POST", "action=enable&confirmation=WRONG", { origin, "sec-fetch-site": "same-origin" }),
      wrongConfirmation.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(enables, 0);
    assert.match(String(wrongConfirmation.result().headers.location), /OWNER_CHANNEL_ENABLE_CONFIRMATION_REQUIRED/);

    const enabled = response();
    await route(request("POST", "action=enable&confirmation=ENABLE+RECEIVE+ONLY", { origin, "sec-fetch-site": "same-origin" }),
      enabled.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(enables, 1);
    assert.equal((await vault.status()).state, "RECEIVE_ONLY");

    const controlled = response();
    await route(request("POST", "action=enable-controlled-human&allowedRecipientWaId=6591234567&confirmation=ENABLE+CONTROLLED+HUMAN",
      { origin, "sec-fetch-site": "same-origin" }), controlled.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(controlledRecipient, "6591234567");
    assert.equal((await vault.status()).state, "CONTROLLED_HUMAN");
    assert.equal((await vault.status()).controlledRecipientConfigured, true);
    const controlledView = response();
    await route(request("GET"), controlledView.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(controlledView.result().body.includes("6591234567"), false);

    const controlledAi = response();
    await route(request("POST", "action=enable-controlled-ai&allowedRecipientWaId=6591234567&confirmation=ENABLE+CONTROLLED+AI",
      { origin, "sec-fetch-site": "same-origin" }), controlledAi.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(aiRecipient, "6591234567");
    assert.equal((await vault.status()).state, "CONTROLLED_AI");
    assert.equal((await readFile(join(root, "channel.json"), "utf8")).includes("6591234567"), false);

    const rejectedAll = response();
    await route(request("POST", "action=enable-all-ai&controlledUatPassed=YES&confirmation=WRONG",
      { origin, "sec-fetch-site": "same-origin" }), rejectedAll.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(allEnables, 0);

    const crossOriginAll = response();
    await route(request("POST", "action=enable-all-ai&controlledUatPassed=YES&confirmation=ENABLE+ALL+CUSTOMERS+AI",
      { origin: "https://other.example.test", "sec-fetch-site": "cross-site" }), crossOriginAll.value,
      new URL(`${origin}/owner/channel-setup`));
    assert.equal(crossOriginAll.result().status, 403);
    assert.equal(allEnables, 0);

    const enabledAll = response();
    await route(request("POST", "action=enable-all-ai&controlledUatPassed=YES&confirmation=ENABLE+ALL+CUSTOMERS+AI",
      { origin, "sec-fetch-site": "same-origin" }), enabledAll.value, new URL(`${origin}/owner/channel-setup`));
    assert.equal(allEnables, 1);
    assert.equal((await vault.status()).state, "ALL_AI");
    assert.equal((await vault.status()).audience, "ALL");

    const disabled = response();
    await route(request("POST", "action=disable", { origin, "sec-fetch-site": "same-origin" }), disabled.value,
      new URL(`${origin}/owner/channel-setup`));
    assert.equal(disables, 1);
    assert.equal((await vault.status()).state, "OFF");
    assert.equal((await vault.status()).controlledRecipientConfigured, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("all Dashboard channel mutations require an explicit exact Origin", async () => {
  const source = await readFile(new URL("../../apps/dashboard/whatsapp-channel-http.ts", import.meta.url), "utf8");
  assert.match(source, /request\.headers\.origin && new URL\(request\.headers\.origin\)\.host === request\.headers\.host/);
  assert.match(source, /request\.headers\["sec-fetch-site"\] === "cross-site" \|\| !exactOrigin/);
});

test("a broken budget file still renders the settings page with its fixed code and the repair form", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-channel-budget-broken-"));
  try {
    const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
    const unused = async () => { throw new Error("NOT_CALLED"); };
    const route = ownerChannelVaultHttp({
      status: async () => ({ status: await vault.status(), unavailableCode: null }), publicOrigin: origin,
      saveCredentials: unused, rotateAccessToken: unused, enableReceiveOnly: unused, enableControlledHuman: unused,
      enableControlledAi: unused, enableAllCustomersAi: unused, recoverBudgetVerifiedNoHttp: unused,
      createOwnerBinding: unused, disable: unused, setDailyAiBudget: unused,
      budgetStatus: async () => { throw new Error("OWNER_WABA_DAILY_AI_LIMIT_INVALID"); },
    });
    const viewed = response();
    assert.equal(await route(request("GET"), viewed.value, new URL(`${origin}/owner/channel-setup`)), true);
    assert.equal(viewed.result().status, 200);
    assert.match(viewed.result().body, /Budget unavailable: <strong>OWNER_WABA_DAILY_AI_LIMIT_INVALID<\/strong>/);
    assert.match(viewed.result().body, /name="dailyLimitUsd" type="number" min="0.50" max="2.00" step="0.01" required/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
