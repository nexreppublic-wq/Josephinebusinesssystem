export class LicenseError extends Error { code: string; temporary: boolean; constructor(code: string, temporary?: boolean); }
export const RENEWAL_SECONDS: number;
export const GRACE_SECONDS: number;
export const CLOUD_REFRESH_SECONDS: number;
export const CLOUD_FRESHNESS_SECONDS: number;
export const PRODUCT: string;
export const AUDIENCE: string;
export function canonical(value: unknown): string;
export function publicKeyFingerprint(encoded: string): string;
export interface LicensePolicy { authority: string; issuer: string; publicKeys: Record<string, string>; }
export interface Installation { id: string; public_key: string; prove(payload: unknown): string; }
export interface LicenseClaims { v: number; license_id: string; entitlement_id: string; product: string; sub: string; iss: string; aud: string; iat: number; exp: number; lease_until: number; refresh_after: number; entitlement_expiry: number | null; installation_id: string; device_key: string; devices: number; max_devices: number; }
export function verifyLicense(token: string, policy: LicensePolicy, installation: Pick<Installation, "id" | "public_key">, now?: number): LicenseClaims;
export function loadLicensePolicy(root?: string): (LicensePolicy & { required: true }) | { required: false };
export function inspectInstallationProfile(directory: string): { state: "ABSENT" | "EMPTY" | "IDENTITY_ONLY" | "IDENTITY_AND_LICENSE"; identityPresent: boolean; licensePresent: boolean };
export function loadInstallation(directory: string, options?: { create?: boolean }): Installation;
export function storeLicense(directory: string, token: string, policy: LicensePolicy, installation: Installation, now?: number): LicenseClaims;
export function localLicenseStatus(directory: string, policy: LicensePolicy, installation: Installation, now?: number): { claims: LicenseClaims; state: string; refreshDue: boolean };
export function authorityRequest(policy: LicensePolicy, path: string, body: unknown, transport?: typeof fetch): Promise<Record<string, unknown>>;
export function refreshLicense(directory: string, policy: LicensePolicy, installation: Installation, transport?: typeof fetch, now?: number): Promise<LicenseClaims>;
export function renewStudentLicense(directory: string, policy: LicensePolicy, installation: Installation, transport?: typeof fetch, now?: number): Promise<{ claims: LicenseClaims; state: string; refreshDue: boolean }>;
export function assertStudentLicense(root?: string): Promise<unknown>;
export function createStudentRequestLicenseGate(root?: string): () => Promise<unknown>;
export function ensureStudentActivation(options?: { manage?: boolean }): Promise<void>;
export function watchStudentLicense(onInvalid: (error: unknown) => void): () => void;
export interface CloudBinding { projectId: string; environmentId: string; serviceId: string; }
export interface CloudLicenseOptions {
  directory: string; policy: LicensePolicy; binding: CloudBinding; transport?: typeof fetch;
  now?: () => number; monotonic?: () => number; create?: boolean;
}
export function cloudInstallationId(binding: CloudBinding, publicKey: string): string;
export function loadCloudInstallation(directory: string, binding: CloudBinding, options?: { create?: boolean }): Installation;
export class CloudLicenseController {
  constructor(options: CloudLicenseOptions);
  assertIdentity(): Installation;
  assertReady(): { claims: LicenseClaims; state: string; refreshDue: boolean };
  assertDispatchReady(): { claims: LicenseClaims; state: string; refreshDue: boolean };
  enableBusinessExecution(): void;
  pauseBusinessExecution(): void;
  status(): { active: boolean; state: string; devices?: number; maxDevices?: number };
  requestOtp(email: string): Promise<{ challengeId: string; expiresIn: number }>;
  activate(challengeId: string, code: string): Promise<LicenseClaims>;
  refresh(options?: { startup?: boolean }): Promise<LicenseClaims>;
  maintain(): Promise<{ claims: LicenseClaims; state: string; refreshDue: boolean }>;
  maintenanceDue(): boolean;
}
export function configureCloudLicenseRuntime(controller: CloudLicenseController): void;
export function assertCloudLicenseReady(): { claims: LicenseClaims; state: string; refreshDue: boolean } | undefined;
