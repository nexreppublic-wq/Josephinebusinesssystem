// Build packaging only. Preserves the official package.json/lock and every Core byte.
// Optional media SDKs are not installed by the base Cloud profile. No license bypass.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
export const MEDIA_ROOTS = Object.freeze(['@remotion/captions', '@remotion/cli', '@remotion/install-whisper-cpp', '@remotion/renderer', '@remotion/transitions', 'remotion']);
export const SALES_ARCHIVE = 'integrations/sales-consultant/vendor/ai-sales-consultant-master-0.3.4.tgz';
export const SALES_SHA256 = '1e107fd69af942204057a1de739003037daee97c70ad5a3e4d8276ba3965b51c';
const approvedLicenses = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'Unlicense', '0BSD']);
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = code => { throw Error(code); };
const isMedia = name => name === 'remotion' || name.startsWith('@remotion/');
function packageName(location) { return location.slice(location.lastIndexOf('node_modules/') + 13); }
function safeLocation(location) {
  if (!/^node_modules\//.test(location) || location.split('/').some(x => !x || x === '..' || x === '.') || /[\\\x00-\x1f:*?]/.test(location)) fail('PROJECTION_LOCK_PATH_INVALID');
}
function resolveDependency(packages, parent, name) {
  if (!/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name)) fail('PROJECTION_PACKAGE_NAME_INVALID');
  let cursor = parent;
  for (;;) {
    const candidate = (cursor ? cursor + '/' : '') + 'node_modules/' + name;
    if (Object.hasOwn(packages, candidate)) return candidate;
    if (!cursor) return null;
    const next = path.posix.dirname(cursor); cursor = next === '.' ? '' : next;
  }
}
export function project(manifest, lock) {
  if (lock.lockfileVersion !== 3 || !lock.packages?.[''] || manifest.name !== lock.name || manifest.version !== lock.version) fail('PROJECTION_LOCK_IDENTITY_INVALID');
  const projectedManifest = structuredClone(manifest), projectedLock = structuredClone(lock);
  delete projectedManifest.scripts;
  const removedRoots = [];
  for (const name of MEDIA_ROOTS) {
    if (!projectedManifest.dependencies?.[name]) fail('PROJECTION_EXPECTED_MEDIA_ROOT_MISSING');
    if (projectedManifest.dependencies[name] !== '4.0.520') fail('PROJECTION_MEDIA_VERSION_CHANGED');
    delete projectedManifest.dependencies[name]; removedRoots.push(name);
  }
  if (projectedManifest.dependencies?.['ai-sales-consultant-master'] !== 'file:' + SALES_ARCHIVE) fail('PROJECTION_SALES_REQUIRED');
  projectedLock.packages[''].dependencies = structuredClone(projectedManifest.dependencies);
  projectedLock.packages[''].devDependencies = structuredClone(projectedManifest.devDependencies);
  const pending = [], retained = new Set();
  function add(parent, name, optional = false) {
    if (isMedia(name)) fail('PROJECTION_NONMEDIA_REQUIRES_MEDIA');
    const location = resolveDependency(lock.packages, parent, name);
    if (!location) { if (optional) return; fail('PROJECTION_REQUIRED_DEPENDENCY_MISSING'); }
    if (!retained.has(location)) { retained.add(location); pending.push(location); }
  }
  for (const name of Object.keys(projectedManifest.dependencies)) add('', name);
  for (const name of Object.keys(projectedManifest.devDependencies)) add('', name);
  while (pending.length) {
    const location = pending.pop(), item = lock.packages[location]; safeLocation(location);
    const name = packageName(location);
    if (isMedia(name)) fail('PROJECTION_MEDIA_REACHED');
    if (item.link) fail('PROJECTION_UNREVIEWED_LINK');
    if (name === 'ai-sales-consultant-master') {
      if (item.version !== '0.3.4' || item.resolved !== 'file:' + SALES_ARCHIVE) fail('PROJECTION_SALES_IDENTITY_CHANGED');
    } else {
      if (!approvedLicenses.has(item.license)) fail('PROJECTION_UNREVIEWED_LICENSE');
      let url; try { url = new URL(item.resolved); } catch { fail('PROJECTION_REGISTRY_INVALID'); }
      if (url.protocol !== 'https:' || url.hostname !== 'registry.npmjs.org' || url.username || url.password || !/^sha512-[A-Za-z0-9+/]+=*$/.test(item.integrity ?? '')) fail('PROJECTION_REGISTRY_INVALID');
    }
    for (const dep of Object.keys(item.dependencies ?? {})) add(location, dep, Object.hasOwn(item.optionalDependencies ?? {}, dep));
    for (const dep of Object.keys(item.optionalDependencies ?? {})) add(location, dep, true);
    for (const dep of Object.keys(item.peerDependencies ?? {})) add(location, dep, item.peerDependenciesMeta?.[dep]?.optional === true);
  }
  projectedLock.packages = Object.fromEntries(Object.entries(projectedLock.packages).filter(([key]) => key === '' || retained.has(key)));
  const removed = Object.entries(lock.packages).filter(([key]) => key && !retained.has(key)).map(([location, item]) => ({ location, name: packageName(location), version: item.version, license: item.license ?? null }));
  const installed = [...retained].sort().map(location => ({ location, name: packageName(location), version: lock.packages[location].version, license: lock.packages[location].license ?? null, optional: lock.packages[location].optional === true, integrity: lock.packages[location].integrity ?? null }));
  return { manifest: projectedManifest, lock: projectedLock, receipt: { schema: 1, purpose: 'BASE_CLOUD_NO_MEDIA_INSTALL', sourceManifestUnchanged: true, sourceLockUnchanged: true, removedRoots, retained: installed, removed, salesArchiveSHA256: SALES_SHA256, fullSalesRuntimePreserved: true, mediaCapability: 'NOT_INSTALLED_NOT_VERIFIED', licenseAuthorityUnchanged: true, thirdPartyGrantInferred: false, studentDistributionApproved: false } };
}
function noLinks(file) {
  for (let cursor = path.resolve(file);;) {
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) fail('PROJECTION_LINK_REJECTED');
    const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent;
  }
}
export function prepare(source, destination) {
  source = path.resolve(source); destination = path.resolve(destination);
  noLinks(source); noLinks(destination);
  const relative = path.relative(source, destination);
  if (!relative || !relative.startsWith('..') && !path.isAbsolute(relative)) fail('PROJECTION_DESTINATION_MUST_BE_OUTSIDE_CORE');
  if (fs.existsSync(destination)) fail('PROJECTION_DESTINATION_NOT_EMPTY');
  const manifestBytes = fs.readFileSync(path.join(source, 'package.json')), lockBytes = fs.readFileSync(path.join(source, 'package-lock.json'));
  const value = project(JSON.parse(manifestBytes), JSON.parse(lockBytes));
  const archive = path.join(source, SALES_ARCHIVE); noLinks(archive);
  const stat = fs.lstatSync(archive);
  if (!stat.isFile() || stat.nlink !== 1 || digest(fs.readFileSync(archive)) !== SALES_SHA256) fail('PROJECTION_SALES_ARCHIVE_CHANGED');
  fs.mkdirSync(destination, { recursive: true }); fs.mkdirSync(path.dirname(path.join(destination, SALES_ARCHIVE)), { recursive: true });
  fs.copyFileSync(archive, path.join(destination, SALES_ARCHIVE));
  fs.writeFileSync(path.join(destination, 'package.json'), JSON.stringify(value.manifest, null, 2) + '\n', { flag: 'wx' });
  fs.writeFileSync(path.join(destination, 'package-lock.json'), JSON.stringify(value.lock, null, 2) + '\n', { flag: 'wx' });
  value.receipt.sourceManifestSHA256 = digest(manifestBytes); value.receipt.sourceLockSHA256 = digest(lockBytes);
  value.receipt.projectedManifestSHA256 = digest(fs.readFileSync(path.join(destination, 'package.json')));
  value.receipt.projectedLockSHA256 = digest(fs.readFileSync(path.join(destination, 'package-lock.json')));
  fs.writeFileSync(path.join(destination, 'projection.receipt.json'), JSON.stringify(value.receipt, null, 2) + '\n', { flag: 'wx' });
  return value.receipt;
}
export function attest(root, receipt) {
  const expected = new Map(receipt.retained.map(p => [p.location, p]));
  const actual = [];
  function modules(directory, relative) {
    for (const name of fs.readdirSync(directory)) {
      if (name.startsWith('.')) continue;
      const parent = path.join(directory, name), stat = fs.lstatSync(parent);
      if (stat.isSymbolicLink() || !stat.isDirectory()) fail('PROJECTION_INSTALLED_PACKAGE_TYPE');
      if (name.startsWith('@')) {
        for (const child of fs.readdirSync(parent)) check(path.join(parent, child), relative + '/' + name + '/' + child);
      } else check(parent, relative + '/' + name);
    }
  }
  function check(directory, location) {
    const spec = expected.get(location);
    if (!spec) fail('PROJECTION_UNAPPROVED_PACKAGE_INSTALLED');
    const stat = fs.lstatSync(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) fail('PROJECTION_INSTALLED_PACKAGE_TYPE');
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    if (pkg.name !== spec.name || pkg.version !== spec.version || isMedia(pkg.name)) fail('PROJECTION_INSTALLED_IDENTITY_CHANGED');
    actual.push(location);
    const nested = path.join(directory, 'node_modules'); if (fs.existsSync(nested)) modules(nested, location + '/node_modules');
  }
  modules(path.join(root, 'node_modules'), 'node_modules');
  for (const item of receipt.retained) if (!item.optional && !actual.includes(item.location)) fail('PROJECTION_REQUIRED_PACKAGE_NOT_INSTALLED');
  return { status: 'BASE_CLOUD_INSTALLED_DEPENDENCIES_VERIFIED', packages: actual.length, mediaPackages: 0, sales: 'EXACT_0.3.4_PRESENT', fullMedia: 'UNAVAILABLE_SEPARATE_LAWFUL_SETUP_REQUIRED' };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, source, destination] = process.argv.slice(2);
    if (command === 'prepare' && source && destination) {
      const result = prepare(source, destination);
      console.log(JSON.stringify({ status: 'LOCKED_BASE_CLOUD_DEPENDENCIES_PREPARED', retained: result.retained.length, removed: result.removed.length, sales: 'PRESERVED', mediaPackages: 0 }));
    } else if (command === 'attest' && source) {
      console.log(JSON.stringify(attest(source, JSON.parse(fs.readFileSync(path.join(source, 'projection.receipt.json'), 'utf8')))));
    } else fail('PROJECTION_COMMAND_INVALID');
  } catch (error) { console.error(/^[A-Z0-9_]+$/.test(error.message) ? error.message : 'PROJECTION_FAILED'); process.exitCode = 1; }
}
