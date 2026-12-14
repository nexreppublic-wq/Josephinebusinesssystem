import { isAbsolute, join, resolve, sep } from 'node:path';

export class DeploymentError extends Error {
  constructor(code) { super(code); this.name = 'DeploymentError'; }
}
export function deploymentConfiguration(env, appRoot) {
  const requireValue = key => {
    const value = env[key]?.trim();
    if (!value) throw new DeploymentError(`REQUIRED_VARIABLE_${key}`);
    return value;
  };
  if (requireValue('NODE_ENV') !== 'production') throw new DeploymentError('PRODUCTION_MODE_REQUIRED');
  const volume = requireValue('RAILWAY_VOLUME_MOUNT_PATH');
  if (!isAbsolute(volume)) throw new DeploymentError('VOLUME_PATH_MUST_BE_ABSOLUTE');
  const root = resolve(volume);
  const app = resolve(appRoot);
  if (root === app || root.startsWith(app + sep) || app.startsWith(root + sep) || root === resolve(root, '..')) {
    throw new DeploymentError('VOLUME_MUST_BE_OUTSIDE_APPLICATION');
  }
  const projectId = requireValue('RAILWAY_PROJECT_ID');
  const environmentId = requireValue('RAILWAY_ENVIRONMENT_ID');
  const serviceId = requireValue('RAILWAY_SERVICE_ID');
  if (![projectId, environmentId, serviceId].every(value => /^[a-zA-Z0-9_-]{1,128}$/.test(value))) throw new DeploymentError('RAILWAY_ID_INVALID');
  const portText = requireValue('PORT');
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) throw new DeploymentError('PORT_INVALID');
  const username = env.PREVIEW_OWNER_USERNAME?.trim() ?? '';
  const passwordHash = env.PREVIEW_OWNER_PASSWORD_SCRYPT?.trim() ?? '';
  const ownerSetupEmail = env.CLOUD_OWNER_SETUP_EMAIL?.trim().toLowerCase();
  if (username || passwordHash) {
    if (!username || !/^(?:scrypt\$[a-f0-9]{32,}\$[a-f0-9]{128}|scrypt-v1\$16384\$8\$1\$33554432\$64\$[a-f0-9]{32}\$[a-f0-9]{128})$/i.test(passwordHash)) throw new DeploymentError('OWNER_PASSWORD_HASH_INVALID');
    if (ownerSetupEmail) throw new DeploymentError('OWNER_AUTH_MODE_CONFLICT');
  } else if (!ownerSetupEmail || ownerSetupEmail.length > 254 || !/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(ownerSetupEmail)) {
    throw new DeploymentError('OWNER_SETUP_EMAIL_REQUIRED');
  }
  let origin;
  try { origin = new URL(requireValue('PREVIEW_PUBLIC_ORIGIN')); }
  catch (error) { if (error instanceof DeploymentError) throw error; throw new DeploymentError('PUBLIC_ORIGIN_INVALID'); }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new DeploymentError('PUBLIC_ORIGIN_INVALID');
  }
  // These names belong to the Authority or a different database architecture.
  for (const key of ['DATABASE_URL', 'LICENSE_SIGNING_PRIVATE_KEY', 'LICENSE_ADMIN_PASSWORD', 'LICENSE_OTP_PEPPER', 'RESEND_API_KEY']) {
    if (env[key]?.trim()) throw new DeploymentError('UNSUPPORTED_OR_AUTHORITY_SECRET_VARIABLE');
  }
  const paths = {
    database: join(root, 'database'), assets: join(root, 'assets'), usageOutbox: join(root, 'usage'),
    license: join(root, 'license'), privateConfig: join(root, 'private-config'), temporary: join(root, 'tmp'),
  };
  const environment = {
    STUDENT_RUNTIME_MODE: 'RAILWAY_CLOUD_V1',
    DASHBOARD_HOST: '0.0.0.0', DASHBOARD_PORT: String(port),
    PREVIEW_DB_PATH: paths.database, ASSET_STORAGE_ROOT: paths.assets,
    PROVIDER_USAGE_OUTBOX_ROOT: paths.usageOutbox, STUDENT_LICENSE_PROFILE: paths.license,
    OPENAI_CREDENTIAL_VAULT_KEY_PATH: join(paths.privateConfig, 'openai-provider-vault.key'),
    TMPDIR: paths.temporary,
  };
  for (const [key, value] of Object.entries(environment)) {
    if (env[key]?.trim() && env[key].trim() !== value) throw new DeploymentError('PERSISTENT_PATH_OR_LISTEN_OVERRIDE_REJECTED');
  }
  return { root, projectId, environmentId, serviceId, port, username, ownerSetupEmail, publicOrigin: origin.origin, paths, environment };
}

export function mountTableContains(text, path) {
  // Linux mountinfo field 5 is the mountpoint. Decode its documented octal escapes.
  return text.split('\n').some(line => {
    const field = line.split(' ')[4];
    return field?.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))) === path;
  });
}
