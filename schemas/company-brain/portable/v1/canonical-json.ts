import { createHash } from "node:crypto";

import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "./portable-company-brain-package.schema.js";

function canonicalize(value: PortableJsonValue, ancestors: Set<object>): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Canonical JSON does not permit non-finite numbers.");
    return JSON.stringify(value);
  }
  if (ancestors.has(value)) throw new TypeError("Canonical JSON does not permit cyclic values.");

  ancestors.add(value);
  try {
    if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item, ancestors)).join(",")}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key]!, ancestors)}`).join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

/** RFC 8785 JSON Canonicalization Scheme for values accepted by the frozen package schema. */
export function canonicalizeJson(value: PortableJsonValue): string {
  return canonicalize(value, new Set<object>());
}

/** Integrity covers every top-level package field except the complete integrity object. */
export function integrityCoveredPayload(
  value: PortableCompanyBrainPackageV1,
): Omit<PortableCompanyBrainPackageV1, "integrity"> {
  const { integrity: _integrity, ...covered } = value;
  return covered;
}

export function digestPortableCompanyBrainPackage(value: PortableCompanyBrainPackageV1): string {
  const canonical = canonicalizeJson(integrityCoveredPayload(value) as PortableJsonValue);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function verifyPortableCompanyBrainPackageDigest(value: PortableCompanyBrainPackageV1): boolean {
  return digestPortableCompanyBrainPackage(value) === value.integrity.digest;
}

