import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { OwnerSalesReadService } from "../../apps/dashboard/owner-sales-read.service.js";
import type { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

function channel(input: {
  companyId: string;
  connectionId: string;
  receiveOnly: boolean;
  controlledHuman: boolean;
  replyPolicy: boolean;
  outboundEnabled: boolean;
}) {
  return {
    companyId: input.companyId,
    connectionId: input.connectionId,
    core: { receiveOnly: input.receiveOnly, replyPolicy: input.replyPolicy ? {} : undefined },
    controlledHumanEnabled: () => input.controlledHuman,
    outboundEnabled: () => input.outboundEnabled,
  } as unknown as WhatsAppDashboardChannelService;
}

// Student item 1: the Sales Center status used to be built without the channel, so it always said
// NOT_CONNECTED and the WhatsApp Inbox (takeover, Human send, draft approval) never appeared.
test("Sales status follows the live student channel through receive-only, controlled Human and AI modes", async () => {
  const database = await createTestDatabase();
  try {
    const companyId = randomUUID(), connectionId = randomUUID();
    await activateSyntheticPortableCompanyBrain(database, companyId);
    await new WhatsAppChannelPersistence(database).configure({
      id: connectionId,
      companyId,
      metaAppId: "10001",
      businessAccountId: "20001",
      wabaId: "30001",
      phoneNumberId: "40001",
      webhookPublicUrl: "https://student.example.test/webhooks/whatsapp",
      credentialReference: "synthetic-student-vault",
    });
    await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',
      cloud_api_confirmed_at=CURRENT_TIMESTAMP,cloud_api_confirmation_reference='SYNTHETIC_OFFLINE_TEST' WHERE id=$1`,
    [connectionId]);

    let current: WhatsAppDashboardChannelService | undefined;
    const service = new OwnerSalesReadService(database, () => current);
    assert.equal((await service.status()).channel, "NOT_CONNECTED");

    current = channel({ companyId, connectionId, receiveOnly: true, controlledHuman: false,
      replyPolicy: false, outboundEnabled: false });
    const receiveOnly = await service.status();
    assert.equal(receiveOnly.channel, "RECEIVE_ONLY");
    assert.equal(receiveOnly.receiveOnly, true);
    assert.equal(receiveOnly.controlledHuman, false);
    assert.equal(receiveOnly.humanHandoff, "READY");

    current = channel({ companyId, connectionId, receiveOnly: true, controlledHuman: true,
      replyPolicy: false, outboundEnabled: true });
    const controlledHuman = await service.status();
    assert.equal(controlledHuman.channel, "CONTROLLED_HUMAN");
    assert.equal(controlledHuman.receiveOnly, false);
    assert.equal(controlledHuman.controlledHuman, true);
    assert.equal(controlledHuman.outboundEnabled, true);

    current = channel({ companyId, connectionId, receiveOnly: false, controlledHuman: false,
      replyPolicy: true, outboundEnabled: true });
    const controlledAi = await service.status();
    assert.equal(controlledAi.channel, "CONNECTED");
    assert.equal(controlledAi.receiveOnly, false);
    assert.equal(controlledAi.controlledHuman, false);
    assert.equal(controlledAi.replyPolicyEnabled, true);

    await database.query("UPDATE whatsapp_channel_connections SET state='CONFIGURATION_REQUIRED' WHERE id=$1", [connectionId]);
    const disconnected = await service.status();
    assert.equal(disconnected.channel, "NOT_CONNECTED");
    assert.equal(disconnected.receiveOnly, false);
    assert.equal(disconnected.controlledHuman, false);
    assert.equal(disconnected.replyPolicyEnabled, false);
    assert.equal(disconnected.outboundEnabled, false);

    current = undefined;
    assert.equal((await service.status()).channel, "NOT_CONNECTED");
  } finally {
    await database.close();
  }
});

test("Dashboard status and Inbox use the same dynamic student channel and render every enabled mode", async () => {
  const server = await readFile(new URL("../../apps/dashboard/server.ts", import.meta.url), "utf8");
  const salesCenter = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
  const inbox = await readFile(new URL("../../apps/dashboard/public/whatsapp-inbox.js", import.meta.url), "utf8");
  const production = await readFile(new URL("../../apps/dashboard/production-server.ts", import.meta.url), "utf8");
  assert.match(server, /new OwnerSalesReadService\(database, options\.whatsappChannel\)/);
  assert.match(server, /typeof options\.whatsappChannel==='function'\?options\.whatsappChannel\(\):options\.whatsappChannel/);
  assert.match(production, /whatsappChannel:\(\)=>studentChannelSetup\.channel\(\)/);
  assert.doesNotMatch(salesCenter, /status\.replyPolicyEnabled\) await mountWhatsAppInbox/);
  assert.match(salesCenter, /WhatsApp Inbox · Receive-only UAT/);
  assert.match(salesCenter, /status\.channel !== "NOT_CONNECTED"/);
  assert.match(inbox, /Refresh status/);
  assert.match(inbox, /WhatsApp Inbox · Controlled Human UAT/);
  assert.match(inbox, /WhatsApp Inbox · AI Auto/);
});
