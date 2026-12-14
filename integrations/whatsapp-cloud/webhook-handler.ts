import type { IncomingMessage, ServerResponse } from "node:http";

import type { WhatsAppChannelConfiguration } from "./config.js";
import type { WhatsAppChannelPersistence } from "./persistence.js";
import { normalizeWhatsAppWebhook } from "./webhook-normalizer.js";
import { verifyWhatsAppChallenge, verifyWhatsAppWebhookSignature } from "./webhook-auth.js";
import { markWebhookRejection } from "./webhook-rejection.js";

/** Count budget for webhook requests that passed the Verify Token (GET) or HMAC signature (POST) check.
 * Anonymous or forged requests never reach it, so they cannot use up Meta's budget. Fixed one-minute window. */
export class VerifiedWebhookBudget {
  #windowStart = Number.NEGATIVE_INFINITY;
  #count = 0;
  constructor(readonly limit = 1_200, readonly windowMs = 60_000, readonly now: () => number = () => Date.now()) {}
  admit(): boolean {
    const at = this.now();
    if (at - this.#windowStart >= this.windowMs) { this.#windowStart = at; this.#count = 0; }
    if (this.#count >= this.limit) return false;
    this.#count += 1;
    return true;
  }
}

export interface WhatsAppClaimedEventQueue {
  readonly persistBeforeAck?: boolean;
  enqueue(eventIds: readonly string[]): void | Promise<void>;
}

class WebhookRequestError extends Error {
  constructor(readonly status: number) {
    super("Webhook request rejected.");
  }
}

async function rawBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const value of request) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    length += chunk.length;
    if (length > limit) throw new WebhookRequestError(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function text(response: ServerResponse, status: number, value: string): void {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(value);
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

export class WhatsAppWebhookHandler {
  constructor(
    readonly config: WhatsAppChannelConfiguration,
    readonly persistence: WhatsAppChannelPersistence,
    readonly queue: WhatsAppClaimedEventQueue,
    readonly bodyLimit = 1_000_000,
    readonly verifiedBudget: VerifiedWebhookBudget = new VerifiedWebhookBudget(),
  ) {}

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const url = new URL(request.url ?? "/", "http://whatsapp-webhook.local");
      if (url.pathname !== "/webhooks/whatsapp") {
        markWebhookRejection(response, "WEBHOOK_PATH_NOT_FOUND");
        text(response, 404, "Not found.");
        return;
      }
      if (request.method === "GET") {
        const result = verifyWhatsAppChallenge({
          mode: url.searchParams.get("hub.mode"),
          presentedToken: url.searchParams.get("hub.verify_token"),
          expectedToken: this.config.webhookVerifyToken,
          challenge: url.searchParams.get("hub.challenge"),
        });
        if (!result.verified) {
          markWebhookRejection(response, "WEBHOOK_VERIFY_TOKEN_MISMATCH");
          text(response, 403, "Verification failed.");
          return;
        }
        if (!this.verifiedBudget.admit()) {
          markWebhookRejection(response, "WEBHOOK_VERIFIED_RATE_LIMITED");
          text(response, 429, "Too many requests.");
          return;
        }
        text(response, 200, result.challenge);
        return;
      }
      if (request.method !== "POST") {
        markWebhookRejection(response, "WEBHOOK_METHOD_NOT_ALLOWED");
        text(response, 405, "Method not allowed.");
        return;
      }
      const body = await rawBody(request, this.bodyLimit);
      const signature = Array.isArray(request.headers["x-hub-signature-256"])
        ? request.headers["x-hub-signature-256"][0]
        : request.headers["x-hub-signature-256"];
      if (!verifyWhatsAppWebhookSignature(body, signature, this.config.metaAppSecret)) {
        markWebhookRejection(response, "WEBHOOK_SIGNATURE_INVALID");
        text(response, 401, "Authentication failed.");
        return;
      }
      if (!this.verifiedBudget.admit()) {
        markWebhookRejection(response, "WEBHOOK_VERIFIED_RATE_LIMITED");
        text(response, 429, "Too many requests.");
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(body.toString("utf8"));
      } catch {
        throw new WebhookRequestError(400);
      }
      const events = normalizeWhatsAppWebhook(payload, body);
      if (events.some(event => event.account.wabaId !== this.config.wabaId || event.account.phoneNumberId !== this.config.phoneNumberId)) {
        markWebhookRejection(response, "WEBHOOK_CHANNEL_SCOPE_MISMATCH");
        text(response, 403, "Channel scope mismatch.");
        return;
      }
      const claims = await this.persistence.claim(events);
      const accepted = claims.filter((claim) => claim.accepted).map((claim) => claim.eventId);
      if (this.queue.persistBeforeAck) {
        // Retry existing durable claims too: a previous request may have failed
        // after claim commit but before Inbox commit. Never run an LLM here.
        await this.queue.enqueue(claims.map(claim => claim.eventId));
        json(response, 200, { accepted: accepted.length, replayed: claims.length - accepted.length });
        return;
      }
      json(response, 200, { accepted: accepted.length, replayed: claims.length - accepted.length });
      queueMicrotask(() => {
        try {
          const queued = this.queue.enqueue(accepted);
          if (queued && typeof queued.catch === "function") void queued.catch(() => undefined);
        } catch {
          // Durable CLAIMED rows remain available for a later worker poll.
        }
      });
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const status = error instanceof WebhookRequestError ? error.status
        : error && typeof error === "object" && "name" in error && error.name === "ZodError" ? 400
        : 503;
      markWebhookRejection(response, status === 400 ? "WEBHOOK_BODY_INVALID" : status === 413 ? "WEBHOOK_BODY_TOO_LARGE" : "WEBHOOK_UNAVAILABLE");
      text(response, status, status === 400 ? "Invalid webhook." : status === 413 ? "Request too large." : "Webhook unavailable.");
    }
  }
}
