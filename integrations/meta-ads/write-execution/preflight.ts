import type { MetaWriteConnectionBinding } from "./contracts.js";

export type MetaWritePreflightState = "NOT_CONFIGURED" | "READ_ONLY" | "WRITE_PERMISSION_UNVERIFIED" | "WRITE_READY" | "BLOCKED";

export interface MetaWritePreflightResult {
  state: MetaWritePreflightState;
  reason: string;
  credentialExposed: false;
}

export function evaluateMetaWritePreflight(connection: MetaWriteConnectionBinding | null, now = new Date()): MetaWritePreflightResult {
  if (!connection || !connection.credentialReference) return { state: "NOT_CONFIGURED", reason: "No server-side Meta credential reference is configured.", credentialExposed: false };
  if (connection.status !== "CONNECTED") return { state: "BLOCKED", reason: "The Meta connection is not in CONNECTED state.", credentialExposed: false };
  if (!connection.writeCapability) return { state: "READ_ONLY", reason: "The current Meta connection is explicitly read-only.", credentialExposed: false };
  if (!connection.scopes.includes("ads_management") || connection.writePermissionVerifiedAt === null) return { state: "WRITE_PERMISSION_UNVERIFIED", reason: "Meta WRITE permission has not been verified for this connection.", credentialExposed: false };
  const verifiedAt = Date.parse(connection.writePermissionVerifiedAt);
  if (!Number.isFinite(verifiedAt) || verifiedAt > now.getTime()) return { state: "BLOCKED", reason: "Meta WRITE permission evidence is invalid.", credentialExposed: false };
  return { state: "WRITE_READY", reason: "Connection metadata contains bounded WRITE readiness evidence.", credentialExposed: false };
}
