// Build packaging only. Not an Authority verifier, rights grant or deployment tool.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const digest = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };
const originName = '.cloud-build/origin.json';
const sealName = '.cloud-build/build.json';
const studentManifestName = '.student-export-manifest.json';
const studentExportId = 'STUDENT_AI_BUSINESS_SYSTEM_MASTER_TEMPLATE_V1_CLEAN_EXPORT';
const referenceCoreSHA256 = '78bcb2ccb16823cefe774c722f28c76d922adc4b03e84a1148de03b7530fb41c';
export function safePath(value) {
  if (typeof value !== 'string' || !value || /[\\\x00-\x1f:*?\[\]#!]/.test(value) ||
      value.startsWith('/') || value.split('/').some(p => !p || p === '.' || p === '..')) fail('SOURCE_PATH_INVALID');
  return value;
}
export function rejectLinkedAncestors(value) {
  for (let cursor = path.resolve(value);;) {
    if (fs.lstatSync(cursor).isSymbolicLink()) fail('SOURCE_LINK_REJECTED');
    const next = path.dirname(cursor); if (next === cursor) break; cursor = next;
  }
}
function privatePath(p) {
  if (['cloud-owner.json','cloud-owner.next','cloud-owner-claim.lock'].includes(p.split('/').at(-1).toLowerCase())) return true;
  const name = p.split('/').at(-1);
  return /(^|\/)(?:data|Profile|private-config|license-profile|backups|uploads|logs|\.cache)(\/|$)/i.test(p) ||
    /(^|\/)\.env(?:\.|$)/.test(p) || /\.(?:pem|key|p12|pfx|db|sqlite3?|dump|log|bak)$/i.test(name) ||
    /^(?:installation|cloud-installation|license|student-volume|provider-vault|credentials|secrets)\.json$/i.test(name);
}
export function inspectText(bytes) {
  // Bounded indicators only; manual origin/content/archive review remains required.
  const text = bytes.toString('utf8');
  if (/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/.test(text) ||
      /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-(?:proj-)?[A-Za-z0-9_-]{35,})\b/.test(text)) fail('SOURCE_SECRET_INDICATOR');
}
export function inventory(root, permitted) {
  rejectLinkedAncestors(root);
  const result = [], folded = new Set();
  function visit(dir, prefix = '') {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = safePath(prefix + name), full = path.join(dir, name), s = fs.lstatSync(full);
      if (s.isSymbolicLink()) fail('SOURCE_LINK_REJECTED');
      if (!prefix && ['.git', 'node_modules'].includes(name)) { if (!s.isDirectory()) fail('SOURCE_IGNORED_ROOT_INVALID'); continue; }
      if (privatePath(p)) fail('SOURCE_PRIVATE_PATH_REJECTED'); // Before content access.
      if (s.isDirectory()) { visit(full, p + '/'); continue; }
      if (!s.isFile() || s.nlink !== 1) fail('SOURCE_FILE_TYPE_REJECTED');
      if ([originName, sealName].includes(p)) continue;
      if (!permitted(p)) fail('SOURCE_OUTSIDE_INVENTORY'); // Do not read unknown files.
      if (folded.has(p.toLowerCase())) fail('SOURCE_CASE_COLLISION'); folded.add(p.toLowerCase());
      const bytes = fs.readFileSync(full);
      if (/\.(?:[cm]?js|[cm]?ts|tsx|json|html|css|md|txt|sql|ya?ml|svg)$/.test(p) || !p.includes('.')) inspectText(bytes);
      result.push({ path: p, bytes: bytes.length, sha256: digest(bytes) });
    }
  }
  visit(root); return result.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}
export function readOrigin(root) {
  rejectLinkedAncestors(path.join(root, '.cloud-build'));
  const file = path.join(root, originName), s = fs.lstatSync(file);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > 2_000_000) fail('SOURCE_ORIGIN_INVALID');
  const raw = fs.readFileSync(file), o = JSON.parse(raw);
  if (o.schema !== 1 || o.releaseClass !== 'E2E01_REFERENCE_TEST_ONLY' || o.formalRelease !== false ||
      o.distributionAuthorized !== false || !Array.isArray(o.packagedBaseline) || !Array.isArray(o.referenceProgram) ||
      !/^[a-f0-9]{64}$/.test(o.referenceCoreSHA256 ?? '')) fail('SOURCE_ORIGIN_INVALID');
  const names = new Set();
  for (const f of o.packagedBaseline) {
    safePath(f.path); if (names.has(f.path.toLowerCase()) || privatePath(f.path) || !/^[a-f0-9]{64}$/.test(f.sha256) || !Number.isSafeInteger(f.bytes) || f.bytes < 0) fail('SOURCE_ORIGIN_INVALID');
    names.add(f.path.toLowerCase());
  }
  return { origin: o, originSHA256: digest(raw) };
}
function studentOriginFromManifest(root) {
  const file = path.join(root, studentManifestName);
  if (!fs.existsSync(file)) fail('STUDENT_SOURCE_MANIFEST_MISSING');
  rejectLinkedAncestors(file);
  let s;
  try { s = fs.lstatSync(file); }
  catch (error) { if (error?.code === 'ENOENT') fail('STUDENT_SOURCE_MANIFEST_MISSING'); throw error; }
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > 2_000_000) fail('STUDENT_SOURCE_MANIFEST_INVALID');
  const raw = fs.readFileSync(file), manifest = JSON.parse(raw);
  if (manifest.schemaVersion !== '1.0.0' || manifest.exportId !== studentExportId ||
      !Number.isSafeInteger(manifest.fileCount) || manifest.fileCount !== manifest.files?.length ||
      !/^[a-f0-9]{64}$/.test(manifest.contentFingerprint ?? '')) fail('STUDENT_SOURCE_MANIFEST_INVALID');
  const names = new Set(), declared = [];
  for (const entry of manifest.files) {
    safePath(entry.path);
    if (names.has(entry.path.toLowerCase()) || privatePath(entry.path) ||
        [originName, sealName, studentManifestName].includes(entry.path) || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? ''))
      fail('STUDENT_SOURCE_MANIFEST_INVALID');
    names.add(entry.path.toLowerCase());
    declared.push({ path: entry.path, sha256: entry.sha256 });
  }
  const sorted = [...declared].sort((a, b) => a.path.localeCompare(b.path));
  if (JSON.stringify(declared) !== JSON.stringify(sorted) ||
      digest(sorted.map(entry => `${entry.path}\0${entry.sha256}\n`).join('')) !== manifest.contentFingerprint)
    fail('STUDENT_SOURCE_MANIFEST_INVALID');
  const packagedBaseline = sorted.map(entry => {
    const target = path.join(root, entry.path);
    if (!fs.existsSync(target)) fail('STUDENT_SOURCE_CONTEXT_MISSING');
    rejectLinkedAncestors(target);
    let stat;
    try { stat = fs.lstatSync(target); }
    catch (error) { if (error?.code === 'ENOENT') fail('STUDENT_SOURCE_CONTEXT_MISSING'); throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('SOURCE_BASELINE_REMOVAL');
    return { path: entry.path, bytes: stat.size, sha256: entry.sha256 };
  });
  packagedBaseline.push({ path: studentManifestName, bytes: raw.length, sha256: digest(raw) });
  packagedBaseline.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  return {
    schema: 1,
    releaseClass: 'E2E01_REFERENCE_TEST_ONLY',
    formalRelease: false,
    distributionAuthorized: false,
    referenceCoreSHA256,
    referenceProgram: [],
    packagedBaseline,
    editScope: { files: ['apps/dashboard/public/app.js'] },
    sourceBootstrap: { kind: 'STUDENT_EXPORT_MANIFEST', manifest: studentManifestName, contentFingerprint: manifest.contentFingerprint },
  };
}
function ensureStudentOrigin(root) {
  const directory = path.join(root, '.cloud-build'), file = path.join(root, originName);
  if (fs.existsSync(file)) return;
  rejectLinkedAncestors(root);
  if (fs.existsSync(directory)) {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('SOURCE_ORIGIN_INVALID');
  } else fs.mkdirSync(directory);
  const origin = studentOriginFromManifest(root);
  fs.writeFileSync(file, JSON.stringify(origin, null, 2) + '\n', { flag: 'wx' });
}
export function allowedChange(p, o) {
  // Trusted student-owned Cloud extensions only. Not a sandbox for untrusted code.
  if (/^extensions\/[a-z][a-z0-9-]{0,47}\/(?:extension\.json|README\.md|pages\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:js|css|html|svg)|api\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.test)?\.(?:ts|js)|employees\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:json|md)|tests\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.test)?\.(?:ts|js|mjs|json))$/.test(p)) return !privatePath(p);

  // Initial acceptance feature only. Wider CRM/new-employee work needs reviewed scope.
  return o.editScope?.files?.includes(p) === true && p === 'apps/dashboard/public/app.js' ||
    p.startsWith('apps/dashboard/public/student/') && /\.(?:js|css|html|json|svg)$/.test(p);
}
export function dockerIgnore(files) {
  const directories = new Set(['.cloud-build']);
  const names = [...files.map(f => safePath(f.path)), originName, sealName];
  for (const p of names) {
    const parts = p.split('/'); parts.pop();
    while (parts.length) { directories.add(parts.join('/')); parts.pop(); }
  }
  // Re-deny each known directory's contents, then allow exact reviewed files.
  // The two explicit student-owned roots must be visible to the in-container
  // verifier even when a learner adds a new extension after the mother
  // manifest was sealed. The verifier still rejects every path that is not
  // accepted by allowedChange(), and private-looking paths are rejected before
  // their contents are read.
  const dirs = [...directories].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b, 'en'));
  return ['# Generated exact context; not a license or permission grant.', '**',
    ...dirs.flatMap(p => ['!' + p, p + '/**']),
    ...[...new Set(names)].sort().map(p => '!' + p),
    '!extensions', '!extensions/**',
    '!apps/dashboard/public/student', '!apps/dashboard/public/student/**',
    ''].join('\n');
}
function permitted(o) {
  const base = new Set(o.packagedBaseline.map(f => f.path));
  return p => base.has(p) || allowedChange(p, o);
}

export const INTERNAL_HANDOFF_SHA256 = 'c8de26d3944f47d9f0d4d10fcb4243fa551257ae97ebd4644d42dab2522fde13';
export function sourceRevision(o, value) {
  if (typeof value === 'string') {
    if (!/^[a-f0-9]{40}$/.test(value)) fail('EXACT_STUDENT_COMMIT_REQUIRED');
    value = { kind: 'GIT_COMMIT', commit: value };
  }
  if (value?.kind === 'GIT_COMMIT' && /^[a-f0-9]{40}$/.test(value.commit ?? ''))
    return { kind: 'GIT_COMMIT', commit: value.commit };
  if (value?.kind === 'OWNER_INTERNAL_FROZEN_CORE' &&
      value.coreSHA256 === o.referenceCoreSHA256 &&
      value.coreSHA256 === '78bcb2ccb16823cefe774c722f28c76d922adc4b03e84a1148de03b7530fb41c' &&
      value.handoffManifestSHA256 === INTERNAL_HANDOFF_SHA256)
    return { kind: value.kind, coreSHA256: value.coreSHA256, handoffManifestSHA256: value.handoffManifestSHA256 };
  fail('EXACT_SOURCE_REVISION_REQUIRED');
}
export function seal(root, identity) {
  const gitIdentity = typeof identity === 'string' || identity?.kind === 'GIT_COMMIT';
  if (gitIdentity) ensureStudentOrigin(root);
  const { origin: o, originSHA256 } = readOrigin(root), revision = sourceRevision(o, identity);
  const commit = revision.kind === 'GIT_COMMIT' ? revision.commit : null;
  const files = inventory(root, permitted(o));
  const current = new Map(files.map(f => [f.path, f]));
  for (const baseline of o.packagedBaseline) {
    const next = current.get(baseline.path);
    if (!next) fail('SOURCE_BASELINE_REMOVAL');
    if (next.sha256 !== baseline.sha256 && baseline.path !== '.dockerignore' &&
        (revision.kind === 'OWNER_INTERNAL_FROZEN_CORE' || !allowedChange(baseline.path, o))) fail('SOURCE_PROTECTED_CHANGE');
  }
  if (revision.kind === 'OWNER_INTERNAL_FROZEN_CORE' && files.some(f => !o.packagedBaseline.some(b => b.path === f.path))) fail('INTERNAL_REFERENCE_HAS_STUDENT_ADDITIONS');
  const ignored = dockerIgnore(files);
  fs.writeFileSync(path.join(root, '.dockerignore'), ignored);
  const ignore = files.find(f => f.path === '.dockerignore');
  if (!ignore) fail('SOURCE_IGNORE_MISSING');
  ignore.bytes = Buffer.byteLength(ignored); ignore.sha256 = digest(ignored);
  const build = { schema: 1, releaseClass: o.releaseClass, formalRelease: false, distributionAuthorized: false,
    publisherAuthenticated: false, licenseAuthorityUnchanged: true, originSHA256, studentCommit: commit, sourceRevision: revision, files };
  fs.writeFileSync(path.join(root, sealName), JSON.stringify(build, null, 2) + '\n');
  return { status: 'SEALED_LOCAL_REFERENCE_BUILD_ONLY', sourceFiles: files.length, studentCommit: commit, sourceRevision: revision,
    originSHA256, inventorySHA256: digest(JSON.stringify(files)), deployAuthorized: false, publishAuthorized: false };
}
export function verify(root) {
  const { origin: o, originSHA256 } = readOrigin(root), full = path.join(root, sealName), s = fs.lstatSync(full);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > 2_000_000) fail('SOURCE_BUILD_SEAL_INVALID');
  const build = JSON.parse(fs.readFileSync(full, 'utf8'));
  if (build.schema !== 1 || build.originSHA256 !== originSHA256 || build.formalRelease !== false ||
      build.publisherAuthenticated !== false || build.distributionAuthorized !== false ||
      build.releaseClass !== o.releaseClass) fail('SOURCE_BUILD_SEAL_INVALID');
  const revision = sourceRevision(o, build.sourceRevision ?? build.studentCommit);
  if (revision.kind === 'OWNER_INTERNAL_FROZEN_CORE' ? build.studentCommit !== null : build.studentCommit !== revision.commit) fail('SOURCE_BUILD_SEAL_INVALID');
  const actual = inventory(root, permitted(o));
  if (JSON.stringify(actual) !== JSON.stringify(build.files)) fail('SOURCE_CHANGED_AFTER_SEAL');
  const current = new Map(actual.map(f => [f.path, f]));
  for (const f of o.packagedBaseline) if (!current.has(f.path) ||
      (current.get(f.path).sha256 !== f.sha256 && f.path !== '.dockerignore' &&
       (revision.kind === 'OWNER_INTERNAL_FROZEN_CORE' || !allowedChange(f.path, o)))) fail('SOURCE_PROTECTED_CHANGE');
  if (revision.kind === 'OWNER_INTERNAL_FROZEN_CORE' && actual.some(f => !o.packagedBaseline.some(b => b.path === f.path))) fail('INTERNAL_REFERENCE_HAS_STUDENT_ADDITIONS');
  if (fs.readFileSync(path.join(root, '.dockerignore'), 'utf8') !== dockerIgnore(actual)) fail('SOURCE_CONTEXT_POLICY_CHANGED');
  return { status: 'VERIFIED_LOCAL_REFERENCE_BUILD_ONLY', sourceFiles: actual.length,
    studentCommit: build.studentCommit, sourceRevision: revision, inventorySHA256: digest(JSON.stringify(actual)),
    formalRelease: false, publisherAuthenticated: false, deployAuthorized: false, publishAuthorized: false };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, root, commit] = process.argv.slice(2);
    if (!root || !['seal', 'verify'].includes(command)) fail('SOURCE_COMMAND_INVALID');
    console.log(JSON.stringify(command === 'seal' ? seal(path.resolve(root), commit) : verify(path.resolve(root))));
  } catch (error) {
    console.error(/^[A-Z0-9_]+$/.test(error.message) ? error.message : 'SOURCE_BUILD_CHECK_FAILED'); process.exitCode = 1;
  }
}
