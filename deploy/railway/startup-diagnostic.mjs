const allowedStages = new Set([
  'CONFIGURATION',
  'VOLUME_MOUNT',
  'DISTRIBUTION_POLICY',
  'VOLUME_INSPECTION',
  'LICENSE_IDENTITY',
  'EXISTING_VOLUME_RESUME',
  'OWNER_AUTH',
  'GATEWAY_CREATION',
  'LISTENER_START',
  'LICENSE_STARTUP_VERIFY',
  'STORAGE_ADMISSION',
  'STORAGE_MARKER',
  'STORAGE_DIRECTORIES',
  'STORAGE_DATABASE_OPEN',
  'STORAGE_MIGRATIONS',
  'STORAGE_SEED',
  'STORAGE_CONFIGURATION',
  'STORAGE_BOOKING_BASELINE',
  'STORAGE_DATABASE_VERIFY',
  'STORAGE_EXTENSION_LAYOUT',
  'STORAGE_CONTROL_PLANE',
  'STORAGE_READY',
  'INITIAL_BUSINESS_RECOVERY',
  'INTERRUPTED_SHUTDOWN_RESUME',
  'DASHBOARD_OPEN',
]);
const safeCode = /^[A-Z][A-Z0-9_]{1,95}$/;
const fixedCodeOf = error => {
  const candidates = error && typeof error === 'object' ? [error.code, error.message] : [];
  return candidates.find(value => typeof value === 'string' && safeCode.test(value)) ?? 'UNKNOWN_ERROR';
};

/** Metadata-only startup evidence. Never emits messages, stacks, paths or values. */
export function startupFailureDiagnostic(stage, error) {
  const fixedStage = allowedStages.has(stage) ? stage : 'UNKNOWN';
  return `STUDENT_CLOUD_STARTUP_FAILED STAGE=${fixedStage} CODE=${fixedCodeOf(error)}`;
}

/** Metadata-only shutdown evidence: the stop did not seal a normal receipt. */
export function shutdownFailureDiagnostic(error) {
  return `STUDENT_CLOUD_SHUTDOWN_FAILED CODE=${fixedCodeOf(error)}`;
}

