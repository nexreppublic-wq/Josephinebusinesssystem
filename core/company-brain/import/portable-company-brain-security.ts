import type { PortableCompanyBrainPackageV1 } from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";

export type PortableCompanyBrainSecurityFinding = {
  code: string;
  path: string;
  category:
    | "API_KEY"
    | "ACCESS_TOKEN"
    | "PASSWORD"
    | "PRIVATE_KEY"
    | "CUSTOMER_PII"
    | "PAYMENT_CREDENTIAL"
    | "MACHINE_PATH"
    | "PRODUCTION_CREDENTIAL";
};

const detectors: Array<{
  code: string;
  category: PortableCompanyBrainSecurityFinding["category"];
  pattern: RegExp;
}> = [
  { code: "OPENAI_API_KEY", category: "API_KEY", pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}\b/ },
  { code: "AWS_ACCESS_KEY", category: "API_KEY", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { code: "META_ACCESS_TOKEN", category: "ACCESS_TOKEN", pattern: /\bEAA[A-Za-z0-9]{30,}\b/ },
  { code: "BEARER_TOKEN", category: "ACCESS_TOKEN", pattern: /\bBearer\s+[A-Za-z0-9._~+\/-]{20,}={0,2}\b/i },
  { code: "PRIVATE_KEY", category: "PRIVATE_KEY", pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { code: "DATABASE_CREDENTIAL", category: "PRODUCTION_CREDENTIAL", pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s:/]+:[^\s@/]+@/i },
  { code: "PASSWORD_ASSIGNMENT", category: "PASSWORD", pattern: /\b(?:password|passwd|pwd)\s*[:=]\s*["']?[A-Za-z0-9!@#$%^&*()_+\-=]{8,}/i },
  { code: "API_KEY_ASSIGNMENT", category: "API_KEY", pattern: /\b(?:api[_ -]?key|client[_ -]?secret)\s*[:=]\s*["']?[A-Za-z0-9._~+\/-]{12,}/i },
  { code: "WINDOWS_MACHINE_PATH", category: "MACHINE_PATH", pattern: /\b[A-Za-z]:\\(?:Users|Documents and Settings|ProgramData)\\[^\s"']+/i },
  { code: "UNIX_MACHINE_PATH", category: "MACHINE_PATH", pattern: /(?:^|\s)\/(?:home|Users|root|var\/lib)\/[^\s"']+/ },
  { code: "EMAIL_ADDRESS", category: "CUSTOMER_PII", pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
];

function visit(value: unknown, path: string, callback: (text: string, path: string) => void): void {
  if (typeof value === "string") {
    callback(value, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => visit(entry, `${path}[${index}]`, callback));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) visit(entry, `${path}.${key}`, callback);
  }
}

function luhn(value: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    let digit = Number(value[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function paymentCardPresent(text: string): boolean {
  for (const match of text.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const digits = match[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true;
  }
  return false;
}

// Frozen V1 validates the identity values as UUIDs and verifies the declared
// SHA-256 digest before this scanner runs. Their internal numeric fragments are
// therefore typed machine metadata, not Human-entered payment data. All other
// package paths remain eligible for card detection.
const paymentCardExcludedTypedMetadataPaths = new Set([
  "$.companyId",
  "$.packageId",
  "$.integrity.digest",
]);

export function detectPortableCompanyBrainSecurityFindings(
  value: PortableCompanyBrainPackageV1,
  sensitiveValues: readonly string[] = [],
): PortableCompanyBrainSecurityFinding[] {
  const findings: PortableCompanyBrainSecurityFinding[] = [];
  const seen = new Set<string>();
  const add = (finding: PortableCompanyBrainSecurityFinding) => {
    const key = `${finding.code}:${finding.path}`;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push(finding);
    }
  };

  visit(value, "$", (text, path) => {
    for (const detector of detectors) {
      if (detector.pattern.test(text)) add({ code: detector.code, path, category: detector.category });
    }
    if (!paymentCardExcludedTypedMetadataPaths.has(path) && paymentCardPresent(text)) {
      add({ code: "PAYMENT_CARD_NUMBER", path, category: "PAYMENT_CREDENTIAL" });
    }
    for (const sensitiveValue of sensitiveValues) {
      if (sensitiveValue.length >= 4 && text.includes(sensitiveValue)) {
        add({ code: "CONFIGURED_SENSITIVE_VALUE", path, category: "PRODUCTION_CREDENTIAL" });
      }
    }
  });

  return findings;
}
