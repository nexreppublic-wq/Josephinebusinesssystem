const CREDENTIAL_KEY = /^(?:accessToken|access_token|token|secret|credentials?|authorizationHeader|authorization_header|apiKey|api_key|password|clientSecret|client_secret)$/i;
const CREDENTIAL_VALUE = /(?:\bBearer\s+\S+|access_token=|EAA[A-Za-z0-9_-]{30,})/i;

export class WorkflowError extends Error {
  constructor(category, field = null) {
    super(field ? `${category}:${field}` : category);
    this.name = "WorkflowError";
    this.category = category;
    this.field = field;
  }
}

export function assertCredentialFree(value, path = "input") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertCredentialFree(item, `${path}[${index}]`));
    return true;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (CREDENTIAL_KEY.test(key)) throw new WorkflowError("CREDENTIAL_MATERIAL_PROHIBITED", path);
      assertCredentialFree(item, `${path}.${key}`);
    }
    return true;
  }
  if (typeof value === "string" && CREDENTIAL_VALUE.test(value)) {
    throw new WorkflowError("CREDENTIAL_MATERIAL_PROHIBITED", path);
  }
  return true;
}

export function requireObject(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WorkflowError("INVALID_OBJECT", field);
  }
  return value;
}

export function requireString(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new WorkflowError("MISSING_REQUIRED_INPUT", field);
  }
  return value.trim();
}

export function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const item of Object.values(value)) deepFreeze(item);
  return value;
}

export function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

export function parseTime(value) {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : null;
}

export function isApprovalCurrent(approval, now = new Date()) {
  if (!approval || approval.status !== "APPROVED") return false;
  const effectiveAt = parseTime(approval.effectiveAt);
  const expiresAt = parseTime(approval.expiresAt);
  const nowMs = now instanceof Date ? now.getTime() : parseTime(now);
  return effectiveAt !== null && expiresAt !== null && nowMs !== null
    && effectiveAt <= nowMs && nowMs < expiresAt;
}
