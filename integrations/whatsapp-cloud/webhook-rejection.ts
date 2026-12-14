import type { ServerResponse } from "node:http";

// Fixed reject codes for the WhatsApp webhook, shared by the Cloud gateway and the channel code.
// The code is attached to the response object in-process (never sent as a header); the gateway
// prints one Deploy Logs line per rejected webhook: status, fixed code and method only — never
// headers, body, tokens, signatures or addresses.
const marks = new WeakMap<ServerResponse, string>();
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;

export function markWebhookRejection(response: ServerResponse, code: string): void {
  if (CODE.test(code)) marks.set(response, code);
}

export function webhookRejectionCode(response: ServerResponse): string | null {
  return marks.get(response) ?? null;
}

/** Code for a rejected response nobody marked (for example a plain-text 421 or 503 further down). */
export function fallbackWebhookCode(status: number): string {
  if (status === 421) return "WEBHOOK_HOST_REJECTED";
  if (status === 503) return "WEBHOOK_UNAVAILABLE";
  return `WEBHOOK_HTTP_${Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0}`;
}

/** At most one line per code per window; later suppressed repeats are counted on the next line. */
export class WebhookRejectionLog {
  readonly #last = new Map<string, { at: number; suppressed: number }>();
  constructor(readonly write: (line: string) => void = line => console.warn(line),
    readonly now: () => number = () => Date.now(), readonly windowMs = 60_000) {}

  record(status: number, code: string, method: string | undefined): boolean {
    const safeCode = CODE.test(code) ? code : fallbackWebhookCode(status);
    const safeMethod = typeof method === "string" && /^[A-Z]{1,10}$/.test(method) ? method : "OTHER";
    const at = this.now();
    const previous = this.#last.get(safeCode);
    if (previous && at - previous.at < this.windowMs) { previous.suppressed += 1; return false; }
    if (this.#last.size >= 256 && !previous) this.#last.clear();
    const suppressed = previous?.suppressed ?? 0;
    this.#last.set(safeCode, { at, suppressed: 0 });
    this.write(`[webhook] rejected status=${Number.isInteger(status) ? status : 0} code=${safeCode} method=${safeMethod}`
      + (suppressed ? ` suppressed=${suppressed}` : ""));
    return true;
  }
}
