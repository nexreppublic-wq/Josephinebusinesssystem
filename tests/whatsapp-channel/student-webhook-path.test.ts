import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { WhatsAppWebhookHandler } from "../../integrations/whatsapp-cloud/webhook-handler.js";

// The student Callback URL is <origin>/webhooks/whatsapp, the same path as the Owner site
// (webhook-handler.ts, webhook-auth.ts and owner-runtime.ts are byte-identical to the Owner copy).
const origin = "https://student-path.example.test";
const secrets = { metaAppSecret: "synthetic-path-meta-secret-123456", accessToken: "synthetic-path-token-123456",
  webhookVerifyToken: "synthetic-path-verify-123456" };

test("student webhook path is exactly /webhooks/whatsapp everywhere", async () => {
  const root = await mkdtemp(join(process.cwd(), ".student-webhook-path-"));
  try {
    const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
    const base = { connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
      phoneNumberId: "40001", graphApiVersion: "v99.0", ...secrets };
    for (const wrong of [`${origin}/webhook/whatsapp`, `${origin}/webhooks/whatsapp/`, `${origin}/webhooks/whatsapp-x`,
      "https://other.example.test/webhooks/whatsapp"]) {
      await assert.rejects(vault.save({ ...base, webhookPublicUrl: wrong }), Error, wrong);
    }
    assert.equal((await vault.save({ ...base, webhookPublicUrl: `${origin}/webhooks/whatsapp` })).configured, true);

    // Path check runs before configuration, persistence or the queue are touched.
    const handler = new WhatsAppWebhookHandler({} as never, {} as never, {} as never);
    let status = 0;
    const target: any = { headersSent: false, writeHead(next: number) { status = next; target.headersSent = true; return target; },
      setHeader() {}, end() {} };
    const request = Object.assign(Readable.from([]), { method: "GET", url: "/webhook/whatsapp?hub.mode=subscribe", headers: {} });
    await handler.handle(request as unknown as IncomingMessage, target as ServerResponse);
    assert.equal(status, 404, "any other path is not the webhook");

    const production = await readFile(new URL("../../apps/dashboard/production-server.ts", import.meta.url), "utf8");
    const webhookRoute = production.indexOf("if(pathname==='/webhooks/whatsapp'){");
    assert.ok(webhookRoute > 0);
    assert.ok(webhookRoute < production.indexOf("if (await auth.handle(request, response)) return;"),
      "Meta reaches the webhook without the Owner login; Host 421 is still checked first");
    assert.ok(production.indexOf("response.writeHead(421") < webhookRoute);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
