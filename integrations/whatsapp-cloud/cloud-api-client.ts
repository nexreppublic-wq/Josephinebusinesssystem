import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";

export interface WhatsAppHttpResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type WhatsAppHttpTransport = (url: URL, init: RequestInit) => Promise<WhatsAppHttpResponse>;

export type WhatsAppSendResult =
  | { status: "SENT"; metaMessageId: string }
  | { status: "AMBIGUOUS"; errorCode: "TIMEOUT" | "TRANSPORT_FAILURE" | "INVALID_SUCCESS_RESPONSE" }
  | { status: "RETRYABLE_FAILURE"; errorCode: "RATE_LIMITED" | "PROVIDER_UNAVAILABLE" }
  | { status: "PERMANENT_FAILURE"; errorCode: "AUTHENTICATION" | "REJECTED" };

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export class InjectedWhatsAppCloudApiClient {
  constructor(
    private readonly options: {
      graphApiVersion: string;
      phoneNumberId: string;
      accessToken: string;
      timeoutMs?: number;
      transport: WhatsAppHttpTransport;
    },
  ) {
    if (!/^v[0-9]+\.[0-9]+$/.test(options.graphApiVersion) || !/^[0-9]+$/.test(options.phoneNumberId)) {
      throw new Error("INVALID_WHATSAPP_CLIENT_CONFIGURATION");
    }
    if (!options.accessToken || typeof options.transport !== "function") {
      throw new Error("WHATSAPP_CLIENT_CONFIGURATION_REQUIRED");
    }
  }

  async sendText(input: { recipientWaId: string; text: string }): Promise<WhatsAppSendResult> {
    if (!/^[0-9]{5,32}$/.test(input.recipientWaId) || !input.text.trim() || input.text.length > 4096) {
      return { status: "PERMANENT_FAILURE", errorCode: "REJECTED" };
    }
    const url = new URL(
      `https://graph.facebook.com/${this.options.graphApiVersion}/${this.options.phoneNumberId}/messages`,
    );
    const body = JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: input.recipientWaId,
      type: "text",
      text: { preview_url: false, body: input.text },
    });
    try {
      const response = await this.options.transport(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.accessToken}`,
          "content-type": "application/json",
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
      });
      const payload = await response.json().catch(() => null);
      assertNoSecrets(payload, "WhatsApp Cloud API response", [this.options.accessToken]);
      if (response.ok) {
        const messages = object(payload)?.messages;
        const first = Array.isArray(messages) ? messages[0] : null;
        const metaMessageId = object(first)?.id;
        return typeof metaMessageId === "string" && metaMessageId.length > 0
          ? { status: "SENT", metaMessageId }
          : { status: "AMBIGUOUS", errorCode: "INVALID_SUCCESS_RESPONSE" };
      }
      if (response.status === 401 || response.status === 403) {
        return { status: "PERMANENT_FAILURE", errorCode: "AUTHENTICATION" };
      }
      if (response.status === 429) return { status: "RETRYABLE_FAILURE", errorCode: "RATE_LIMITED" };
      if (response.status >= 500) return { status: "RETRYABLE_FAILURE", errorCode: "PROVIDER_UNAVAILABLE" };
      return { status: "PERMANENT_FAILURE", errorCode: "REJECTED" };
    } catch (error) {
      return error instanceof DOMException && error.name === "TimeoutError" || error instanceof Error && error.name === "AbortError"
        ? { status: "AMBIGUOUS", errorCode: "TIMEOUT" }
        : { status: "AMBIGUOUS", errorCode: "TRANSPORT_FAILURE" };
    }
  }
}
