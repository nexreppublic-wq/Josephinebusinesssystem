import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { metaConnectionMarkup, metaText } from "../../apps/dashboard/public/meta.js";
import { StudentChannelSetup } from "../../apps/dashboard/student-channel-setup.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

// Student item 3: the Settings WhatsApp card used to read environment variables, always said
// NOT_CONNECTED and told the student to set environment variables. In the student cloud it now
// shows the private Vault and opens the WhatsApp settings page.
const meta = { status: "NOT_CONNECTED", setupPrepared: false, readCapability: false };

test("student cloud Settings card shows the Vault mode and opens the WhatsApp settings page", () => {
  for (const language of ["zh", "en"]) {
    const html = metaConnectionMarkup(meta, true, language, { source: "STUDENT_VAULT", configuration: "CONFIGURED",
      mode: "CONTROLLED_AI", audience: "EXACT", running: true, unavailableCode: null });
    assert.match(html, /data-whatsapp-vault/);
    assert.match(html, /<a class="button accent" href="\/owner\/channel-setup" id="whatsapp-open-setup">/);
    assert.ok(html.includes(metaText("whatsappMode_CONTROLLED_AI", language)));
    assert.ok(html.includes(metaText("whatsappAudience_EXACT", language)));
    assert.ok(html.includes(metaText("RUNNING", language)));
    assert.ok(!html.includes('id="whatsapp-connect"'), "no env-only connect button");
    assert.ok(!html.includes(metaText("whatsappSetup", language)), "no environment-variable instruction");
    assert.ok(!html.includes(metaText("whatsappConnectHint", language)), "no permanent NOT_CONNECTED hint");
    assert.notEqual(metaText("whatsappMode_ALL_AI", language), "whatsappMode_ALL_AI");

    const unavailable = metaConnectionMarkup(meta, true, language, { source: "STUDENT_VAULT", configuration: "CONFIGURED",
      mode: "RECEIVE_ONLY", audience: "NONE", running: false, unavailableCode: "OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED" });
    assert.match(unavailable, /OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED/);
    const brainRequired = metaConnectionMarkup({ ...meta, setupUnavailableCode: "ACTIVE_COMPANY_BRAIN_REQUIRED" }, true, language,
      { source: "STUDENT_VAULT", configuration: "NOT_CONFIGURED", mode: "OFF", audience: "NONE", running: false, unavailableCode: null });
    assert.ok(!brainRequired.includes('id="whatsapp-open-setup"'), "the setup link waits for an ACTIVE Company Brain like the other setup links");
  }
});

test("the student Vault summary feeds /api/system in the student cloud", async () => {
  const root = await mkdtemp(join(process.cwd(), ".student-whatsapp-card-"));
  const database = await createTestDatabase();
  try {
    const setup = new StudentChannelSetup(database, root, "https://student-card.example.test");
    assert.deepEqual(await setup.dashboardSummary(), { source: "STUDENT_VAULT", configuration: "NOT_CONFIGURED", mode: "OFF",
      audience: "NONE", running: false, unavailableCode: null });
    const server = await readFile(new URL("../../apps/dashboard/server.ts", import.meta.url), "utf8");
    assert.match(server, /options\.studentChannelSetup\?\{\.\.\.system,whatsapp:await options\.studentChannelSetup\.dashboardSummary\(\)\}:system/);
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});
