const credentialAssignmentPattern =
  /\b(?:OPENAI_API_KEY|API_KEY|ACCESS_TOKEN|CLIENT_SECRET)\s*=\s*["']?[A-Za-z0-9._-]{12,}/i;
const providerKeyPattern = /\bsk-[A-Za-z0-9_-]{12,}\b/;

export class SecretExposureError extends Error {
  constructor(location: string) {
    super(`Credential-like material is not allowed in ${location}.`);
    this.name = "SecretExposureError";
  }
}

export function assertNoSecrets(
  value: unknown,
  location: string,
  sensitiveValues: readonly string[] = [],
): void {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  if (credentialAssignmentPattern.test(serialized) || providerKeyPattern.test(serialized)) {
    throw new SecretExposureError(location);
  }
  for (const secret of sensitiveValues.filter((candidate) => candidate.length >= 8)) {
    if (serialized.includes(secret)) throw new SecretExposureError(location);
  }
}
