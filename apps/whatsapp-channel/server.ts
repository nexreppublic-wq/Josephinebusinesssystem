import { createServer, type Server } from "node:http";

import { WhatsAppWebhookHandler } from "../../integrations/whatsapp-cloud/webhook-handler.js";

/** Dedicated public webhook boundary. It is intentionally separate from the Dashboard server. */
export function createWhatsAppWebhookServer(handler: WhatsAppWebhookHandler): Server {
  return createServer((request, response) => void handler.handle(request, response));
}
