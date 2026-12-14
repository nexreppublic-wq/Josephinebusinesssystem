// Dependency-free: this gate runs before npm ci. No authority signing key belongs here.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign, verify } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export const PRODUCT = "AI_BUSINESS_SYSTEM_V1";
export const AUDIENCE = "student-master";
export const RENEWAL_SECONDS = 30 * 86400;
export const GRACE_SECONDS = 7 * 86400;
// Capacity is asserted only by the verified Authority signature.
export const CLOUD_REFRESH_SECONDS = 45 * 60;
export const CLOUD_FRESHNESS_SECONDS = 60 * 60;
const sourceRoot = fileURLToPath(new URL("./", import.meta.url));
const allowedClaims = ["v", "license_id", "entitlement_id", "product", "sub", "iss", "aud", "iat", "exp", "lease_until", "refresh_after", "entitlement_expiry", "installation_id", "device_key", "devices", "max_devices"];
export class LicenseError extends Error {
  constructor(code, temporary = false) { super(code); this.name = "LicenseError"; this.code = code; this.temporary = temporary; }
}
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
export function publicKeyFingerprint(encoded) {
  const key = createPublicKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519" || key.export({ format: "der", type: "spki" }).toString("base64") !== encoded) throw new LicenseError("INVALID_DEVICE_KEY");
  return createHash("sha256").update(Buffer.from(encoded, "base64")).digest("hex");
}
function validatedAuthorityKeys(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new LicenseError("LICENSE_AUTHORITY_CONFIGURATION_INVALID");
  const entries = Object.entries(value);
  if (entries.length === 0) throw new LicenseError("LICENSE_AUTHORITY_NOT_CONFIGURED");
  if (entries.length > 8) throw new LicenseError("LICENSE_AUTHORITY_CONFIGURATION_INVALID");
  const keys = {};
  for (const [keyId, encoded] of entries) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(keyId) || typeof encoded !== "string" || encoded.length > 2048
      || !/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n$/.test(encoded)) throw new LicenseError("LICENSE_AUTHORITY_CONFIGURATION_INVALID");
    try {
      const key = createPublicKey(encoded);
      if (key.asymmetricKeyType !== "ed25519" || key.export({ format: "pem", type: "spki" }).toString() !== encoded) throw new Error();
    } catch { throw new LicenseError("LICENSE_AUTHORITY_CONFIGURATION_INVALID"); }
    keys[keyId] = encoded;
  }
  return keys;
}
export function verifyLicense(token, policy, installation, now = Math.floor(Date.now() / 1000)) {
  try {
    if (typeof token !== "string" || token.length > 8192) throw new Error();
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error();
    const [headerPart, claimPart, signature] = parts;
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    if (canonical(Object.keys(header).sort()) !== canonical(["alg", "kid", "typ"]) || header.alg !== "EdDSA" || header.typ !== "student-license+jwt" || !Object.hasOwn(policy.publicKeys, header.kid)) throw new Error();
    const authorityKey = createPublicKey(policy.publicKeys[header.kid]);
    if (authorityKey.asymmetricKeyType !== "ed25519" || !verify(null, Buffer.from(`${headerPart}.${claimPart}`), authorityKey, Buffer.from(signature, "base64url"))) throw new Error();
    const claims = JSON.parse(Buffer.from(claimPart, "base64url").toString("utf8"));
    if (canonical(Object.keys(claims).sort()) !== canonical([...allowedClaims].sort())) throw new Error();
    for (const field of ["license_id", "entitlement_id", "sub", "installation_id", "device_key"]) if (typeof claims[field] !== "string" || !claims[field] || claims[field].length > 254) throw new Error();
    for (const field of ["iat", "exp", "lease_until", "refresh_after", "devices", "max_devices"]) if (!Number.isSafeInteger(claims[field])) throw new Error();
    if (claims.v !== 1 || claims.product !== PRODUCT || claims.iss !== policy.issuer || claims.aud !== AUDIENCE || ![2, 6].includes(claims.max_devices) || claims.devices < 1 || claims.devices > claims.max_devices
      || claims.iat > now + 300 || claims.refresh_after !== claims.iat + RENEWAL_SECONDS || claims.lease_until !== claims.refresh_after || claims.exp !== claims.lease_until + GRACE_SECONDS
      || claims.exp <= now || (claims.entitlement_expiry !== null && (!Number.isSafeInteger(claims.entitlement_expiry) || claims.entitlement_expiry <= now))
      || claims.installation_id !== installation.id || claims.device_key !== publicKeyFingerprint(installation.public_key)) throw new Error();
    return claims;
  } catch { throw new LicenseError("LICENSE_INVALID_EXPIRED_OR_WRONG_INSTALLATION"); }
}
export function loadLicensePolicy(root = sourceRoot) {
  let policy;
  try { policy = JSON.parse(readFileSync(join(root, "config/student-license.public.json"), "utf8")); }
  catch { policy = null; }
  let student = existsSync(join(root, ".student-clean-export-root"));
  try { student ||= JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name === "student-ai-business-system-master-template"; } catch { /* helpers may be isolated test fixtures */ }
  if (!student && (!policy || policy.distribution === "OWNER_SOURCE")) return { required: false };
  if (policy?.distribution !== "LICENSED_STUDENT") throw new LicenseError("LICENSE_DISTRIBUTION_POLICY_MISSING");
  if (!policy.authority || !policy.issuer || !policy.publicKeys || Object.keys(policy.publicKeys).length === 0) throw new LicenseError("LICENSE_AUTHORITY_NOT_CONFIGURED");
  if (JSON.stringify(Object.keys(policy).sort()) !== JSON.stringify(["authority", "distribution", "issuer", "publicKeys"].sort())) throw new LicenseError("LICENSE_AUTHORITY_CONFIGURATION_INVALID");
  let origin;
  try { origin = new URL(policy.authority); }
  catch { throw new LicenseError("LICENSE_AUTHORITY_CONFIGURATION_INVALID"); }
  if (origin.protocol !== "https:" || origin.origin !== policy.authority || origin.username || origin.password || policy.issuer !== policy.authority) throw new LicenseError("LICENSE_AUTHORITY_CONFIGURATION_INVALID");
  return { distribution: policy.distribution, authority: policy.authority, issuer: policy.issuer, publicKeys: validatedAuthorityKeys(policy.publicKeys), required: true };
}
function profilePath(root = sourceRoot) {
  const base = process.platform === "win32" ? process.env.LOCALAPPDATA : process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  const path = process.env.STUDENT_LICENSE_PROFILE || (base && join(base, "AI-Business-System-License"));
  if (!path || !isAbsolute(path)) throw new LicenseError("LICENSE_PROFILE_PATH_INVALID");
  const resolved = resolve(path);
  const project = realpathSync(root);
  const insideProject = value => value === project || value.startsWith(project + sep);
  if (insideProject(resolved)) throw new LicenseError("LICENSE_PROFILE_MUST_BE_OUTSIDE_BUSINESS_FOLDER");
  mkdirSync(resolved, { recursive: true, mode: 0o700 });
  if (lstatSync(resolved).isSymbolicLink() || insideProject(realpathSync(resolved))) throw new LicenseError("LICENSE_PROFILE_PATH_INVALID");
  return resolved;
}
function atomicJson(path, value) {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
}
function dpapi(value, decrypt) {
  // Fixed command; key bytes travel only through stdin, never command arguments/logs.
  const action = decrypt ? "Unprotect" : "Protect";
  const script = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $r=[Security.Cryptography.ProtectedData]::${action}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($r))`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { input: value, encoding: "utf8", shell: false, windowsHide: true, timeout: 10000 });
  if (result.status !== 0 || result.error || !/^[A-Za-z0-9+/]+={0,2}$/.test(result.stdout.trim())) throw new LicenseError("INSTALLATION_KEY_PROTECTION_FAILED");
  return result.stdout.trim();
}
// Installer/Repair preflight: metadata only, no mkdir, proof-key read, token read
// or Authority call. A clean empty profile alone does not prove first install;
// the installer must additionally rule out an existing program/data installation.
export function inspectInstallationProfile(directory) {
  if (!isAbsolute(directory)) throw new LicenseError("LICENSE_PROFILE_PATH_INVALID");
  if (!existsSync(directory)) return { state: "ABSENT", identityPresent: false, licensePresent: false };
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || resolve(realpathSync(directory)).toLowerCase() !== resolve(directory).toLowerCase()) throw new LicenseError("INSTALLATION_PROFILE_INVALID");
  if (process.platform !== "win32" && (stat.mode & 0o077)) throw new LicenseError("INSTALLATION_PROFILE_PERMISSIONS_UNSAFE");
  const names = readdirSync(directory);
  for (const name of names) {
    if (!["installation.json", "license.json"].includes(name)) throw new LicenseError("INSTALLATION_PROFILE_RECOVERY_REQUIRED");
    const entry = lstatSync(join(directory, name));
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 || entry.size < 1 || entry.size > 16384) throw new LicenseError("INSTALLATION_PROFILE_INVALID");
    if (process.platform !== "win32" && (entry.mode & 0o077)) throw new LicenseError("INSTALLATION_PROFILE_PERMISSIONS_UNSAFE");
  }
  const identityPresent = names.includes("installation.json"), licensePresent = names.includes("license.json");
  if (!identityPresent && licensePresent) throw new LicenseError("INSTALLATION_IDENTITY_RECOVERY_REQUIRED");
  return { state: identityPresent ? (licensePresent ? "IDENTITY_AND_LICENSE" : "IDENTITY_ONLY") : "EMPTY", identityPresent, licensePresent };
}
export function loadInstallation(directory, { create = true } = {}) {
  let profile = inspectInstallationProfile(directory);
  if (!profile.identityPresent) {
    if (!create || process.env.NEXREP_EXISTING_INSTALLATION === "1") throw new LicenseError("INSTALLATION_IDENTITY_RECOVERY_REQUIRED");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // Recheck after mkdir to protect an interrupted/concurrent first install.
    profile = inspectInstallationProfile(directory);
  }
  const path = join(directory, "installation.json");
  let record;
  if (!profile.identityPresent) {
    const pair = generateKeyPairSync("ed25519");
    const privateBytes = pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    record = { id: randomUUID(), public_key: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"), protection: process.platform === "win32" ? "DPAPI_CURRENT_USER" : "OWNER_ONLY", protected_key: process.platform === "win32" ? dpapi(privateBytes, false) : privateBytes };
    // Exclusive creation prevents concurrent first runs from silently replacing identity.
    try { writeFileSync(path, JSON.stringify(record), { mode: 0o600, flag: "wx" }); }
    catch { throw new LicenseError("INSTALLATION_IDENTITY_RECOVERY_REQUIRED"); }
  } else { try { record = JSON.parse(readFileSync(path, "utf8")); } catch { throw new LicenseError("INSTALLATION_IDENTITY_RECOVERY_REQUIRED"); } }
  try {
    if (!record || Object.keys(record).sort().join() !== "id,protected_key,protection,public_key"
        || typeof record.id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(record.id)
        || typeof record.public_key !== "string" || typeof record.protected_key !== "string"
        || record.protection !== (process.platform === "win32" ? "DPAPI_CURRENT_USER" : "OWNER_ONLY")) throw new Error();
    publicKeyFingerprint(record.public_key);
    const privateKey = createPrivateKey({ key: Buffer.from(record.protection === "DPAPI_CURRENT_USER" ? dpapi(record.protected_key, true) : record.protected_key, "base64"), type: "pkcs8", format: "der" });
    if (privateKey.asymmetricKeyType !== "ed25519" || createPublicKey(privateKey).export({ format: "der", type: "spki" }).toString("base64") !== record.public_key) throw new Error();
    return { id: record.id, public_key: record.public_key, prove: payload => sign(null, Buffer.from(canonical(payload)), privateKey).toString("base64url") };
  } catch { throw new LicenseError("INSTALLATION_IDENTITY_RECOVERY_REQUIRED"); }
}
export function storeLicense(directory, token, policy, installation, now = Math.floor(Date.now() / 1000)) {
  const claims = verifyLicense(token, policy, installation, now);
  atomicJson(join(directory, "license.json"), { token, last_seen: now, blocked: false });
  return claims;
}
export function localLicenseStatus(directory, policy, installation, now = Math.floor(Date.now() / 1000)) {
  let saved;
  try { saved = JSON.parse(readFileSync(join(directory, "license.json"), "utf8")); } catch { throw new LicenseError("LICENSE_ACTIVATION_REQUIRED"); }
  if (saved.blocked) throw new LicenseError("LICENSE_REFRESH_REJECTED_CONTACT_ADMIN");
  if (!Number.isSafeInteger(saved.last_seen) || saved.last_seen > now + 300) throw new LicenseError("LICENSE_CLOCK_ROLLBACK_DETECTED");
  const claims = verifyLicense(saved.token, policy, installation, now);
  if (now - saved.last_seen > 60) atomicJson(join(directory, "license.json"), { ...saved, last_seen: now });
  return { claims, state: now >= claims.lease_until ? "OUTAGE_GRACE" : "ACTIVE", refreshDue: now >= claims.refresh_after };
}
// Negotiate before sending OTP/proof/token. Empty DTO is rejected by V2 exact
// validation before activation/refresh; V7 routes it to Owner login. This is NOT
// retry/fallback after a valid business operation, which could consume an OTP.
async function authorityEndpoint(policy, requested, transport) {
  if (!["/v2/activate", "/v2/refresh"].includes(requested)) return requested;
  let response;
  try { response = await transport(policy.authority + requested, { method: "POST", redirect: "manual", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(15000) }); }
  catch { throw new LicenseError("LICENSE_AUTHORITY_UNAVAILABLE_NO_RETRY", true); }
  if (response.status === 303) {
    let destination; try { destination = new URL(response.headers.get("location"), policy.authority); } catch {}
    if (destination?.origin === policy.authority && destination.pathname === "/auth/login" && !destination.search && !destination.hash) return requested.replace("/v2/", "/v1/");
  }
  if (response.status === 429 || response.status >= 500) throw new LicenseError("LICENSE_AUTHORITY_TEMPORARILY_UNAVAILABLE", true);
  let text; try { text = await response.text(); } catch { throw new LicenseError("LICENSE_AUTHORITY_UNAVAILABLE_NO_RETRY", true); }
  if (text.length > 16384) throw new LicenseError("LICENSE_AUTHORITY_RESPONSE_INVALID", true);
  let value; try { value = JSON.parse(text); } catch { throw new LicenseError("LICENSE_AUTHORITY_PROTOCOL_NOT_VERIFIED", true); }
  if (response.status === 400 && value?.code === "INVALID_REQUEST_FIELDS") return requested;
  if (response.status === 404 && value?.code === "NOT_FOUND") return requested.replace("/v2/", "/v1/");
  throw new LicenseError("LICENSE_AUTHORITY_PROTOCOL_NOT_VERIFIED", true);
}
export async function authorityRequest(policy, path, body, transport = fetch) {
  path = await authorityEndpoint(policy, path, transport);
  let response;
  try { response = await transport(`${policy.authority}${path}`, { method: "POST", redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) }); }
  catch { throw new LicenseError("LICENSE_AUTHORITY_UNAVAILABLE_NO_RETRY", true); }
  if (response.status === 404 && ["/v2/activate", "/v2/refresh"].includes(path)) throw new LicenseError("LICENSE_POLICY_V2_REQUIRES_AUTHORITY_UPDATE", true);
  if (response.status === 429 || response.status >= 500) throw new LicenseError("LICENSE_AUTHORITY_TEMPORARILY_UNAVAILABLE", true);
  let text;
  try { text = await response.text(); }
  catch { throw new LicenseError("LICENSE_AUTHORITY_UNAVAILABLE_NO_RETRY", true); }
  if (text.length > 16384) throw new LicenseError("LICENSE_AUTHORITY_RESPONSE_INVALID");
  let value; try { value = JSON.parse(text); } catch { throw new LicenseError("LICENSE_AUTHORITY_RESPONSE_INVALID"); }
  if (!response.ok) throw new LicenseError(typeof value.code === "string" && /^[A-Z_]{1,80}$/.test(value.code) ? value.code : "LICENSE_AUTHORITY_REQUEST_REJECTED");
  return value;
}
export async function refreshLicense(directory, policy, installation, transport = fetch, now = Math.floor(Date.now() / 1000)) {
  const saved = JSON.parse(readFileSync(join(directory, "license.json"), "utf8"));
  // Expired licenses may be refreshed online; the authority independently verifies signature and device.
  const payload = { operation: "refresh", token: saved.token, installation_id: installation.id, public_key: installation.public_key, timestamp: now, nonce: randomUUID() };
  try {
    const result = await authorityRequest(policy, "/v2/refresh", { ...payload, proof: installation.prove(payload) }, transport);
    return storeLicense(directory, result.license, policy, installation, now);
  } catch (error) {
    if (["ENTITLEMENT_NOT_ACTIVE", "DEVICE_NOT_ACTIVE", "LICENSE_INVALID"].includes(error.code)) atomicJson(join(directory, "license.json"), { ...saved, blocked: true });
    throw error;
  }
}
const renewals = new Map();
// One attempt per scheduled renewal; durable hourly backoff, never a blind retry.
// Only license profile metadata is touched, never student business data.
export async function renewStudentLicense(directory, policy, installation, transport = fetch, now = Math.floor(Date.now() / 1000)) {
  if (renewals.has(directory)) return renewals.get(directory);
  const pending = (async () => {
    const path = join(directory, "license.json");
    const saved = JSON.parse(readFileSync(path, "utf8"));
    if (saved.blocked) throw new LicenseError("LICENSE_REFRESH_REJECTED_CONTACT_ADMIN");
    if (!Number.isSafeInteger(saved.last_seen) || saved.last_seen > now + 300) throw new LicenseError("LICENSE_CLOCK_ROLLBACK_DETECTED");
    const issued = JSON.parse(Buffer.from(saved.token.split(".")[1], "base64url").toString("utf8"));
    const claims = verifyLicense(saved.token, policy, installation, issued.iat);
    if (now < claims.refresh_after) return localLicenseStatus(directory, policy, installation, now);
    if (!saved.renew_after || now >= saved.renew_after) {
      atomicJson(path, { ...saved, renew_after: now + 3600, last_seen: now });
      try { await refreshLicense(directory, policy, installation, transport, now); }
      catch (error) {
        if (!error.temporary) {
          const current = JSON.parse(readFileSync(path, "utf8"));
          atomicJson(path, { ...current, blocked: true });
          throw error;
        }
        // A temporary outage never extends the signed seven-day grace deadline.
      }
    }
    return localLicenseStatus(directory, policy, installation, now);
  })();
  renewals.set(directory, pending);
  try { return await pending; } finally { renewals.delete(directory); }
}
async function maintainStudentLicense(root = sourceRoot) {
  if (cloudRuntime) return cloudRuntime.maintain();
  assertCloudLicenseReady();
  const policy = loadLicensePolicy(root);
  if (!policy.required) return null;
  const directory = profilePath(root);
  return renewStudentLicense(directory, policy, loadInstallation(directory));
}
export async function assertStudentLicense(root = sourceRoot) {
  if (cloudRuntime) return cloudRuntime.assertReady();
  assertCloudLicenseReady();
  const policy = loadLicensePolicy(root);
  if (!policy.required) return null;
  const directory = profilePath(root);
  return localLicenseStatus(directory, policy, loadInstallation(directory));
}
// HTTP reads reuse only a proof-validated PUBLIC identity while its exact file bytes
// remain unchanged. Token signature, blocked flag, expiry, capacity and clock are
// still checked on every request. Private proof material is never cached here.
export function createStudentRequestLicenseGate(root = sourceRoot) {
  let admitted = null;
  return async () => {
    if (cloudRuntime) return cloudRuntime.assertReady();
    assertCloudLicenseReady();
    const policy = loadLicensePolicy(root);
    if (!policy.required) return null;
    const directory = profilePath(root);
    try {
      const profile = inspectInstallationProfile(directory);
      if (!profile.identityPresent) throw new LicenseError("INSTALLATION_IDENTITY_RECOVERY_REQUIRED");
      const identityPath = join(directory,"installation.json");
      const digest = createHash("sha256").update(readFileSync(identityPath)).digest("hex");
      if (!admitted || admitted.directory !== directory || admitted.digest !== digest) {
        admitted = null;
        const installation = loadInstallation(directory,{create:false});
        if (createHash("sha256").update(readFileSync(identityPath)).digest("hex") !== digest) throw new LicenseError("INSTALLATION_IDENTITY_RECOVERY_REQUIRED");
        admitted = {directory,digest,installation:{id:installation.id,public_key:installation.public_key}};
      }
      return localLicenseStatus(directory,policy,admitted.installation);
    } catch (error) { admitted = null; throw error; }
  };
}
export function watchStudentLicense(onInvalid) {
  const timer = setInterval(() => { void maintainStudentLicense().catch(onInvalid); }, 30000);
  timer.unref();
  return () => clearInterval(timer);
}
export async function ensureStudentActivation({ manage = false } = {}) {
  if (cloudRuntime || process.env.STUDENT_RUNTIME_MODE === "RAILWAY_CLOUD_V1") throw new LicenseError("CLOUD_USE_HTTPS_ONBOARDING");
  const policy = loadLicensePolicy();
  if (!policy.required) return;
  const directory = profilePath();
  const installation = loadInstallation(directory);
  try {
    await renewStudentLicense(directory, policy, installation);
    if (!manage) {
      return;
    }
  } catch { /* show activation / refresh UI, never skip the gate */ }
  const { createActivationServer } = await import("./student-license-ui.mjs");
  const { openDefaultBrowser } = await import("./student-process.mjs");
  const session = await createActivationServer({ policy, directory, installation });
  process.stdout.write(`Activate your AI Business System in the browser:\n${session.url}\nKeep this window open.\n`);
  try { await openDefaultBrowser(session.url); await session.completed; }
  finally { await session.close(); }
  await assertStudentLicense();
}

// Explicit cloud mode; desktop profiles, UI, renewal and signed v1 claims stay unchanged.
let cloudRuntime;
export function configureCloudLicenseRuntime(controller) {
  if (cloudRuntime) throw new LicenseError("CLOUD_RUNTIME_ALREADY_CONFIGURED");
  if (!(controller instanceof CloudLicenseController)) throw new LicenseError("CLOUD_RUNTIME_CONFIGURATION_INVALID");
  cloudRuntime = controller;
}
export function assertCloudLicenseReady() {
  if (cloudRuntime) return cloudRuntime.assertDispatchReady();
  if (process.env.STUDENT_RUNTIME_MODE) throw new LicenseError("CLOUD_RUNTIME_NOT_CONFIGURED");
}
function cloudBinding(value) {
  if (!value || Object.keys(value).sort().join() !== "environmentId,projectId,serviceId"
      || !Object.values(value).every(id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id))) throw new LicenseError("CLOUD_BINDING_INVALID");
  return { projectId: value.projectId, environmentId: value.environmentId, serviceId: value.serviceId };
}
export function cloudInstallationId(binding, publicKey) {
  const digest = createHash("sha256").update("nexrep:railway-cloud-installation:v1\n")
    .update(canonical({ ...cloudBinding(binding), publicKeyFingerprint: publicKeyFingerprint(publicKey) })).digest().subarray(0, 16);
  digest[6] = (digest[6] & 15) | 128;
  digest[8] = (digest[8] & 63) | 128;
  const hex = digest.toString("hex");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}
function cloudDirectory(directory, create) {
  if (!isAbsolute(directory) || resolve(directory) === dirname(resolve(directory))) throw new LicenseError("CLOUD_PROFILE_PATH_INVALID");
  if (!existsSync(directory)) {
    if (!create) throw new LicenseError("CLOUD_IDENTITY_MISSING_RECOVERY_REQUIRED");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(directory) !== resolve(directory)) throw new LicenseError("CLOUD_PROFILE_PATH_INVALID");
  if (process.platform !== "win32" && (stat.mode & 0o077)) throw new LicenseError("CLOUD_PROFILE_PERMISSIONS_UNSAFE");
}
function cloudJson(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) throw new LicenseError("CLOUD_PROFILE_INVALID");
  if (process.platform !== "win32" && (stat.mode & 0o077)) throw new LicenseError("CLOUD_PROFILE_PERMISSIONS_UNSAFE");
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new LicenseError("CLOUD_PROFILE_INVALID"); }
}
export function loadCloudInstallation(directory, binding, { create = true } = {}) {
  const expected = cloudBinding(binding);
  cloudDirectory(directory, create);
  const path = join(directory, "cloud-installation.json");
  if (existsSync(join(directory, "installation.json"))) throw new LicenseError("CLOUD_REFUSES_DESKTOP_PROFILE");
  if (!existsSync(path)) {
    if (!create || readdirSync(directory).length) throw new LicenseError("CLOUD_IDENTITY_MISSING_RECOVERY_REQUIRED");
    const pair = generateKeyPairSync("ed25519");
    const public_key = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const record = { version: 1, runtime: "RAILWAY_CLOUD_V1", binding: expected, id: cloudInstallationId(expected, public_key),
      public_key, protection: "OWNER_ONLY_CLOUD_V1", protected_key: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") };
    writeFileSync(path, JSON.stringify(record), { flag: "wx", mode: 0o600 });
  }
  const record = cloudJson(path);
  if (Object.keys(record).sort().join() !== "binding,id,protected_key,protection,public_key,runtime,version"
      || record.version !== 1 || record.runtime !== "RAILWAY_CLOUD_V1" || record.protection !== "OWNER_ONLY_CLOUD_V1") throw new LicenseError("CLOUD_PROFILE_INVALID");
  if (canonical(cloudBinding(record.binding)) !== canonical(expected)
      || record.id !== cloudInstallationId(expected, record.public_key)) throw new LicenseError("CLOUD_BINDING_MISMATCH");
  let privateKey;
  try {
    privateKey = createPrivateKey({ key: Buffer.from(record.protected_key, "base64"), format: "der", type: "pkcs8" });
    if (privateKey.asymmetricKeyType !== "ed25519"
        || createPublicKey(privateKey).export({ format: "der", type: "spki" }).toString("base64") !== record.public_key) throw new Error();
  } catch { throw new LicenseError("CLOUD_INSTALLATION_KEY_INVALID"); }
  return Object.freeze({ id: record.id, public_key: record.public_key, prove: payload => sign(null, Buffer.from(canonical(payload)), privateKey).toString("base64url") });
}
export class CloudLicenseController {
  #directory; #policy; #binding; #transport; #now; #monotonic;
  #verifiedAt = null; #nextAttempt = Infinity; #pending; #blocked = false; #outage = false; #executionAllowed = false;
  constructor({ directory, policy, binding, transport = fetch, now = () => Math.floor(Date.now() / 1000), monotonic = () => performance.now(), create = true }) {
    const origin = new URL(policy.authority);
    if (origin.protocol !== "https:" || origin.origin !== policy.authority || origin.username || origin.password || policy.issuer !== policy.authority) throw new LicenseError("LICENSE_AUTHORITY_CONFIGURATION_INVALID");
    validatedAuthorityKeys(policy.publicKeys);
    this.#directory = directory; this.#policy = Object.freeze({ ...policy, publicKeys: Object.freeze({ ...policy.publicKeys }) });
    this.#binding = Object.freeze(cloudBinding(binding)); this.#transport = transport; this.#now = now; this.#monotonic = monotonic;
    loadCloudInstallation(directory, this.#binding, { create });
  }
  assertIdentity() { return loadCloudInstallation(this.#directory, this.#binding, { create: false }); }
  #saved() {
    const installation = this.assertIdentity();
    if (!existsSync(join(this.#directory, "license.json"))) throw new LicenseError("LICENSE_ACTIVATION_REQUIRED");
    const saved = cloudJson(join(this.#directory, "license.json"));
    if (canonical(saved.cloud_binding) !== canonical({ version: 1, ...this.#binding, installationId: installation.id })) throw new LicenseError("CLOUD_LICENSE_BINDING_MISMATCH");
    if (!Number.isSafeInteger(saved.last_seen) || saved.last_seen > this.#now() + 300) throw new LicenseError("LICENSE_CLOCK_ROLLBACK_DETECTED");
    return { saved, installation };
  }
  #accept(token, installation) {
    const claims = verifyLicense(token, this.#policy, installation, this.#now());
    if (claims.iat < this.#now() - 120) throw new LicenseError("CLOUD_AUTHORITY_RESPONSE_STALE");
    this.assertIdentity();
    atomicJson(join(this.#directory, "license.json"), { token, last_seen: this.#now(), blocked: false,
      cloud_binding: { version: 1, ...this.#binding, installationId: installation.id } });
    this.#verifiedAt = this.#monotonic(); this.#nextAttempt = this.#verifiedAt + CLOUD_REFRESH_SECONDS * 1000;
    this.#blocked = false; this.#outage = false;
    return claims;
  }
  #deny() {
    this.#blocked = true; this.#verifiedAt = null; this.#executionAllowed = false;
    try { const { saved } = this.#saved(); atomicJson(join(this.#directory, "license.json"), { ...saved, blocked: true }); } catch {}
  }
  assertReady() {
    const { saved, installation } = this.#saved();
    if (this.#blocked || saved.blocked) throw new LicenseError("LICENSE_REFRESH_REJECTED_CONTACT_ADMIN");
    const claims = verifyLicense(saved.token, this.#policy, installation, this.#now());
    if (this.#verifiedAt === null) throw new LicenseError("CLOUD_ONLINE_VERIFICATION_REQUIRED");
    const elapsed = this.#monotonic() - this.#verifiedAt;
    if (elapsed < 0 || elapsed >= CLOUD_FRESHNESS_SECONDS * 1000) throw new LicenseError("CLOUD_LICENSE_FRESHNESS_EXPIRED");
    return { claims, state: this.#outage ? "OUTAGE_WITHIN_FRESHNESS" : "ACTIVE", refreshDue: this.#monotonic() >= this.#nextAttempt };
  }
  status() {
    try { const status = this.assertReady(); return { active: true, state: status.state, devices: status.claims.devices, maxDevices: status.claims.max_devices }; }
    catch (error) { return { active: false, state: error instanceof LicenseError ? error.code : "CLOUD_LICENSE_REQUIRED" }; }
  }
  assertDispatchReady() {
    const status = this.assertReady();
    if (!this.#executionAllowed) throw new LicenseError("CLOUD_BUSINESS_EXECUTION_PAUSED");
    return status;
  }
  enableBusinessExecution() { this.assertReady(); this.#executionAllowed = true; }
  pauseBusinessExecution() { this.#executionAllowed = false; }
  async requestOtp(email) {
    const installation = this.assertIdentity();
    if (typeof email !== "string" || email.length > 254) throw new LicenseError("INVALID_EMAIL");
    const result = await authorityRequest(this.#policy, "/v1/otp", { email, installation_id: installation.id, public_key: installation.public_key }, this.#transport);
    if (typeof result.challenge_id !== "string" || !/^[a-f0-9-]{36}$/.test(result.challenge_id) || result.expires_in !== 600) throw new LicenseError("LICENSE_AUTHORITY_RESPONSE_INVALID");
    return { challengeId: result.challenge_id, expiresIn: 600 };
  }
  async activate(challengeId, code) {
    if (this.#pending) throw new LicenseError("CLOUD_VERIFICATION_IN_PROGRESS");
    const operation = (async () => {
      const installation = this.assertIdentity();
      if (typeof challengeId !== "string" || !/^[a-f0-9-]{36}$/.test(challengeId) || typeof code !== "string" || !/^\d{6}$/.test(code)) throw new LicenseError("OTP_REQUIRED");
      const payload = { operation: "activate", challenge_id: challengeId, code, installation_id: installation.id, public_key: installation.public_key };
      const result = await authorityRequest(this.#policy, "/v2/activate", { ...payload, proof: installation.prove(payload) }, this.#transport);
      return this.#accept(result.license, installation);
    })();
    this.#pending = operation;
    try { return await operation; } finally { this.#pending = undefined; }
  }
  async refresh({ startup = false } = {}) {
    if (this.#pending) return this.#pending;
    const operation = (async () => {
      const { saved, installation } = this.#saved();
      if (startup && saved.blocked) throw new LicenseError("LICENSE_REFRESH_REJECTED_CONTACT_ADMIN");
      let issued;
      try { issued = JSON.parse(Buffer.from(saved.token.split(".")[1], "base64url").toString("utf8")); }
      catch { throw new LicenseError("LICENSE_INVALID_EXPIRED_OR_WRONG_INSTALLATION"); }
      verifyLicense(saved.token, this.#policy, installation, issued.iat);
      const payload = { operation: "refresh", token: saved.token, installation_id: installation.id, public_key: installation.public_key, timestamp: this.#now(), nonce: randomUUID() };
      try {
        const result = await authorityRequest(this.#policy, "/v2/refresh", { ...payload, proof: installation.prove(payload) }, this.#transport);
        return this.#accept(result.license, installation);
      } catch (error) {
        if (error instanceof LicenseError && error.temporary) this.#outage = true;
        else this.#deny();
        throw error;
      }
    })();
    this.#pending = operation;
    try { return await operation; } finally { this.#pending = undefined; }
  }
  async maintain() {
    this.assertReady();
    if (this.#monotonic() >= this.#nextAttempt) {
      this.#nextAttempt = this.#monotonic() + CLOUD_REFRESH_SECONDS * 1000;
      try { await this.refresh(); }
      catch (error) { if (!(error instanceof LicenseError) || !error.temporary) throw error; }
    }
    return this.assertReady();
  }
  maintenanceDue() {
    this.assertReady();
    return this.#monotonic() >= this.#nextAttempt;
  }
}
