import { createHash, createHmac, timingSafeEqual } from "node:crypto";

function constantTimeTextEqual(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left, "utf8").digest();
  const rightHash = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftHash, rightHash);
}

export function verifyWhatsAppChallenge(input: {
  mode: string | null;
  presentedToken: string | null;
  expectedToken: string;
  challenge: string | null;
}): { verified: true; challenge: string } | { verified: false } {
  if (
    input.mode !== "subscribe" ||
    input.presentedToken === null ||
    input.challenge === null ||
    !constantTimeTextEqual(input.presentedToken, input.expectedToken)
  ) {
    return { verified: false };
  }
  return { verified: true, challenge: input.challenge };
}

export function verifyWhatsAppWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const hex = signatureHeader.slice("sha256=".length);
  if (!/^[a-f0-9]{64}$/i.test(hex)) return false;
  const actual = Buffer.from(hex, "hex");
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
