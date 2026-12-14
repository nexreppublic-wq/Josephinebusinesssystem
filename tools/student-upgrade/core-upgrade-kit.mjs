// Code-only Student Core Upgrade Kit. It never opens /data, activates a
// license, runs a migration, calls a provider or deploys Railway. Its check
// command only runs the repo's own `npm run check` steps and writes logs outside the repo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const studentManifestName = '.student-export-manifest.json';
const journalName = '.student-core-upgrade-journal.json';
const kitManifestName = 'core-upgrade-kit.json';
const targetManifestName = 'target-student-export-manifest.json';
const knownFailuresName = 'known-check-failures.json';
const contractVersion = 'student-cloud-core-upgrade-v1';
const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };

export function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes(':') ||
      /[\x00-\x1f*?"<>|]/.test(value) || value.startsWith('/') ||
      value.split('/').some(part => !part || part === '.' || part === '..' || /[.\s]$/.test(part) || reserved.test(part))) {
    fail('CORE_UPGRADE_PATH_INVALID');
  }
  return value;
}

function within(root, relative) {
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, ...safeRelative(relative).split('/'));
  if (target === resolvedRoot || !target.startsWith(resolvedRoot + path.sep)) fail('CORE_UPGRADE_PATH_ESCAPE');
  return target;
}

function exists(target) {
  try { fs.lstatSync(target); return true; }
  catch (error) { if (error?.code === 'ENOENT') return false; throw error; }
}

function rejectLinks(root, target) {
  const resolvedRoot = path.resolve(root), resolvedTarget = path.resolve(target);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) fail('CORE_UPGRADE_PATH_ESCAPE');
  for (let cursor = resolvedTarget;; cursor = path.dirname(cursor)) {
    if (exists(cursor) && fs.lstatSync(cursor).isSymbolicLink()) fail('CORE_UPGRADE_LINK_REJECTED');
    if (cursor === resolvedRoot) break;
    const parent = path.dirname(cursor);
    if (parent === cursor) fail('CORE_UPGRADE_PATH_ESCAPE');
  }
}

function readRegular(root, relative, limit = 5_000_000) {
  const target = within(root, relative);
  rejectLinks(root, target);
  if (!exists(target)) fail('CORE_UPGRADE_FILE_MISSING');
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit) fail('CORE_UPGRADE_FILE_INVALID');
  return fs.readFileSync(target);
}

function hashRegular(root, relative) {
  return digest(readRegular(root, relative, 100_000_000));
}

function validateStudentManifestBytes(raw) {
  let manifest;
  try { manifest = JSON.parse(raw); } catch { fail('CORE_UPGRADE_STUDENT_MANIFEST_INVALID'); }
  if (manifest.schemaVersion !== '1.0.0' || typeof manifest.exportId !== 'string' || !manifest.exportId ||
      !Number.isSafeInteger(manifest.fileCount) || manifest.fileCount !== manifest.files?.length ||
      !/^[a-f0-9]{64}$/.test(manifest.contentFingerprint ?? '')) fail('CORE_UPGRADE_STUDENT_MANIFEST_INVALID');
  const names = new Set();
  const files = manifest.files.map(entry => {
    safeRelative(entry.path);
    if (names.has(entry.path.toLowerCase()) || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) fail('CORE_UPGRADE_STUDENT_MANIFEST_INVALID');
    names.add(entry.path.toLowerCase());
    return { path: entry.path, sha256: entry.sha256 };
  });
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path, 'en'));
  if (JSON.stringify(files) !== JSON.stringify(sorted) ||
      digest(sorted.map(entry => `${entry.path}\0${entry.sha256}\n`).join('')) !== manifest.contentFingerprint) {
    fail('CORE_UPGRADE_STUDENT_MANIFEST_INVALID');
  }
  return { manifest, files: sorted, raw };
}

function readStudentManifest(root, relative = studentManifestName) {
  return validateStudentManifestBytes(readRegular(root, relative));
}

// Every file under database/migrations counts, whatever its extension, so a
// renamed or differently suffixed schema file cannot slip through.
const migrationPath = /^database\/migrations\//i;

function migrationDeclarations(files) {
  return files.filter(file => migrationPath.test(file.path))
    .map(file => `${file.path}:${file.sha256}`);
}

// Files that decide how the database schema is created, migrated, checked at
// startup or bound into the cold-start receipt. A code-only kit must leave every
// one of them byte-identical; a change here is a schema release, not a code upgrade.
const schemaLayerFiles = new Set([
  // Startup schema gate and the startup path that calls it.
  'core/student-update/cloud-startup-schema.ts',
  'deploy/railway/start.mjs',
  'deploy/railway/storage.ts',
  'deploy/railway/config.mjs',
  'deploy/railway/config.d.mts',
  'deploy/railway/classroom/baseline.ts',
  'apps/dashboard/production-server.ts',
  'apps/dashboard/student-cloud-joint-entry.ts',
  // Cold-start receipt: binds the migration inventory and the reference core hash.
  'core/student-update/cloud-clean-restart.ts',
  'tools/cloud-build/source-build.mjs',
  // Offline signed-migration engines and the release trust they rely on.
  'core/student-update/verified-sql-upgrade.ts',
  'core/student-update/synthetic-upgrade-executor.ts',
  'core/student-update/synthetic-cloud-release.ts',
  'core/student-update/synthetic-cloud-recovery.ts',
  'core/student-update/cloud-synthetic-restart.ts',
  'core/student-update/release-trust.ts',
  'core/student-update/release-lifecycle.ts',
  'core/student-update/release-authority.ts',
  'apps/student-update/windows/desktop-signed-migration.ts',
  'apps/student-update/windows/desktop-maintenance.ts',
  // The planner this runner loads from the student's repo on the next upgrade.
  'core/student-update/upgrade-preflight.ts',
  // Start command, and the PGlite version that fixes the on-disk database format.
  'dockerfile',
  'railway.json',
  'package.json',
  'package-lock.json',
]);

// database/ holds the migration SQL, loaders, checksum rule, DB open/path code and
// seed SQL; only database/repositories/ is ordinary query code. SQL-type files
// anywhere else (for example the classroom booking baseline) count as schema too.
export function schemaLayerPath(relative) {
  const lower = relative.toLowerCase();
  return (lower.startsWith('database/') && !lower.startsWith('database/repositories/')) ||
    /\.(?:sql|ddl|psql|pgsql)$/.test(lower) || schemaLayerFiles.has(lower);
}

function schemaLayerDeclarations(files) {
  return files.filter(file => schemaLayerPath(file.path))
    .map(file => `${file.path}:${file.sha256}`);
}

function assertNoSchemaChange(from, to) {
  if (JSON.stringify(migrationDeclarations(from)) !== JSON.stringify(migrationDeclarations(to))) {
    fail('CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN');
  }
  if (JSON.stringify(schemaLayerDeclarations(from)) !== JSON.stringify(schemaLayerDeclarations(to))) {
    fail('CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN');
  }
}

function releaseInventory(value, label) {
  return {
    releaseId: `${label}:${value.manifest.contentFingerprint}`,
    contractVersion,
    migrations: migrationDeclarations(value.files),
    files: value.files,
  };
}

function alwaysStudentOwned(relative) {
  return /^extensions\//.test(relative) || /^apps\/dashboard\/public\/student\//.test(relative);
}

function reviewableStudentFrontend(relative) {
  return relative === 'apps/dashboard/public/app.js';
}

function localInventory(repoRoot, paths) {
  const files = [];
  for (const relative of [...new Set(paths)].sort((a, b) => a.localeCompare(b, 'en'))) {
    const target = within(repoRoot, relative);
    rejectLinks(repoRoot, target);
    if (!exists(target)) continue;
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('CORE_UPGRADE_LOCAL_FILE_INVALID');
    files.push({ path: relative, sha256: digest(fs.readFileSync(target)) });
  }
  return files;
}

async function plannerFor(repoRoot) {
  const target = within(repoRoot, 'core/student-update/upgrade-preflight.ts');
  rejectLinks(repoRoot, target);
  if (!exists(target)) fail('CORE_UPGRADE_PLANNER_MISSING');
  const module = await import(pathToFileURL(target).href);
  if (typeof module.planStudentUpgrade !== 'function') fail('CORE_UPGRADE_PLANNER_INVALID');
  return module.planStudentUpgrade;
}

function normalizedPlan(raw, baseline, local) {
  const base = new Map(baseline.files.map(file => [file.path, file.sha256]));
  const current = new Map(local.map(file => [file.path, file.sha256]));
  const converted = new Set();
  const files = raw.files.map(item => {
    const preserve = alwaysStudentOwned(item.path) ||
      (reviewableStudentFrontend(item.path) && current.has(item.path) && current.get(item.path) !== base.get(item.path));
    if (preserve && ['CONFLICT', 'REMOVAL_REVIEW'].includes(item.action)) {
      converted.add(`${item.action}:${item.path}`);
      return { ...item, action: 'PRESERVE' };
    }
    return item;
  });
  const blockers = raw.blockers.filter(blocker => !converted.has(blocker));
  return { ...raw, files, blockers, status: blockers.length ? 'BLOCKED' : 'PLAN_ONLY' };
}

// Plain-Chinese guidance for students. Explanations never weaken a blocker.
const blockerHelpZh = [
  [/^STUDENT_FRONTEND_MODIFIED:/, '你改过这个官方前端文件，而这次更新也要换掉它。为了不覆盖你的改动，升级先停下，没有改任何文件。下一步：请你的Codex或Claude Code把你加的功能搬到 extensions/<扩展ID>/（网址是 /extensions/<扩展ID>/，限制见升级说明第6节），先离线测试，再把这个文件还原成官方原版，然后重新运行 plan。做不到时请找老师。'],
  [/^LOCAL_ALREADY_TARGET:/, '这个文件已经和新版本完全一样（可能之前手工复制过新版文件），工具无法确认来源，先停下，没有改任何文件。下一步：回到升级前干净的 Git commit，不要手工改文件，再重新运行 plan。'],
  [/^CONFLICT:/, '你改过这个官方受保护文件，而这次更新也要换掉它。工具不会覆盖你的改动，没有改任何文件。下一步：让你的Codex或Claude Code给你看三方差异（官方旧版、官方新版、你的版本），由你决定怎么处理；做不到时请找老师。'],
  [/^REMOVAL_REVIEW:/, '新版本不再包含这个官方文件。代码升级包不允许删除官方文件，先停下，请找老师。'],
  [/^MIGRATION_REVIEW_REQUIRED$/, '这次更新会改变数据库结构，代码升级包不能做这种更新，先停下，请找老师。'],
  [/^CONTRACT_REVIEW_REQUIRED$/, '升级工具的版本与你的系统不匹配，先停下，请找老师。'],
];

function explainBlocker(blocker) {
  const separator = blocker.indexOf(':');
  const help = blockerHelpZh.find(([pattern]) => pattern.test(blocker));
  return { code: separator < 0 ? blocker : blocker.slice(0, separator), path: separator < 0 ? null : blocker.slice(separator + 1),
    explanationZh: help ? help[1] : '未知的阻塞原因，先停下，请找老师。' };
}

// A declared operation the student's repo cannot take safely becomes a readable
// blocker. Any other plan/kit difference stays a hard failure.
function declaredOperationBlockers(plan, local, operations) {
  const planned = new Map(plan.files.map(item => [item.path, item.action]));
  const current = new Map(local.map(file => [file.path, file.sha256]));
  const blockers = [];
  for (const item of operations) {
    const action = planned.get(item.path);
    if (action === item.action) continue;
    if (action === 'PRESERVE' && reviewableStudentFrontend(item.path)) blockers.push(`STUDENT_FRONTEND_MODIFIED:${item.path}`);
    else if (action === 'UNCHANGED' && current.get(item.path) === item.toSha256) blockers.push(`LOCAL_ALREADY_TARGET:${item.path}`);
  }
  return blockers;
}

function operationFingerprint(operations) {
  return digest(operations.map(item => `${item.action}\0${item.path}\0${item.fromSha256 ?? ''}\0${item.toSha256}\0${item.bytes}\n`).join(''));
}

function parseKit(raw) {
  let kit;
  try { kit = JSON.parse(raw); } catch { fail('CORE_UPGRADE_KIT_INVALID'); }
  if (kit.schemaVersion !== '1.0.0' || kit.mode !== 'CODE_ONLY_NO_SCHEMA_MIGRATION' ||
      !/^[a-z0-9][a-z0-9-]{0,95}$/.test(kit.kitId ?? '') || kit.contractVersion !== contractVersion ||
      kit.ownerApprovalRequired !== true || kit.publisherSignatureVerified !== false ||
      !/^[a-f0-9]{64}$/.test(kit.from?.contentFingerprint ?? '') ||
      !/^[a-f0-9]{64}$/.test(kit.from?.manifestSha256 ?? '') ||
      !/^[a-f0-9]{64}$/.test(kit.to?.contentFingerprint ?? '') ||
      !/^[a-f0-9]{64}$/.test(kit.to?.manifestSha256 ?? '') ||
      !/^[a-f0-9]{64}$/.test(kit.runnerSha256 ?? '') ||
      !Array.isArray(kit.operations) || !/^[a-f0-9]{64}$/.test(kit.payloadFingerprint ?? '')) {
    fail('CORE_UPGRADE_KIT_INVALID');
  }
  // null means the kit ships no known-failure list: every check failure counts as new.
  const known = kit.knownCheckFailures;
  if (known !== null && (!known || typeof known !== 'object' || Object.keys(known).sort().join() !== 'count,sha256' ||
      !/^[a-f0-9]{64}$/.test(known.sha256 ?? '') || !Number.isSafeInteger(known.count) || known.count < 0)) {
    fail('CORE_UPGRADE_KIT_INVALID');
  }
  const names = new Set();
  const operations = kit.operations.map(item => {
    safeRelative(item.path);
    if (!['ADD', 'REPLACE'].includes(item.action) || names.has(item.path.toLowerCase()) ||
        (item.action === 'ADD' ? item.fromSha256 !== null : !/^[a-f0-9]{64}$/.test(item.fromSha256 ?? '')) ||
        !/^[a-f0-9]{64}$/.test(item.toSha256 ?? '') || !Number.isSafeInteger(item.bytes) || item.bytes < 0 ||
        alwaysStudentOwned(item.path)) fail('CORE_UPGRADE_KIT_INVALID');
    names.add(item.path.toLowerCase());
    return item;
  });
  // The kit itself may not carry schema files, even if its target manifest hides the change.
  if (operations.some(item => migrationPath.test(item.path))) fail('CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN');
  if (operations.some(item => schemaLayerPath(item.path))) fail('CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN');
  const sorted = [...operations].sort((a, b) => a.path.localeCompare(b.path, 'en'));
  if (JSON.stringify(operations) !== JSON.stringify(sorted) || operationFingerprint(sorted) !== kit.payloadFingerprint) {
    fail('CORE_UPGRADE_KIT_INVALID');
  }
  return { kit, operations: sorted, raw };
}

function inventoryKitPaths(root) {
  const paths = [];
  function visit(directory, prefix = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      safeRelative(relative);
      const target = path.join(directory, entry.name), stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) fail('CORE_UPGRADE_LINK_REJECTED');
      if (entry.isDirectory()) visit(target, relative);
      else if (entry.isFile() && stat.nlink === 1) paths.push(relative);
      else fail('CORE_UPGRADE_KIT_INVALID');
    }
  }
  visit(root);
  return paths.sort((a, b) => a.localeCompare(b, 'en'));
}

function kitFiles(kitRoot) {
  const kitRaw = readRegular(kitRoot, kitManifestName);
  const parsed = parseKit(kitRaw);
  if (hashRegular(kitRoot, 'core-upgrade-kit.mjs') !== parsed.kit.runnerSha256) fail('CORE_UPGRADE_RUNNER_MISMATCH');
  const targetRaw = readRegular(kitRoot, targetManifestName);
  const target = validateStudentManifestBytes(targetRaw);
  if (digest(targetRaw) !== parsed.kit.to.manifestSha256 || target.manifest.contentFingerprint !== parsed.kit.to.contentFingerprint) {
    fail('CORE_UPGRADE_TARGET_MANIFEST_MISMATCH');
  }
  for (const item of parsed.operations) {
    const payload = readRegular(kitRoot, `payload/${item.path}`, Math.max(1, item.bytes + 1));
    if (payload.length !== item.bytes || digest(payload) !== item.toSha256) fail('CORE_UPGRADE_PAYLOAD_MISMATCH');
  }
  let knownFailures = null;
  if (parsed.kit.knownCheckFailures) {
    const raw = readRegular(kitRoot, knownFailuresName);
    if (digest(raw) !== parsed.kit.knownCheckFailures.sha256) fail('CORE_UPGRADE_KNOWN_FAILURES_MISMATCH');
    knownFailures = validateKnownFailuresBytes(raw);
    if (knownFailures.contentFingerprint !== parsed.kit.to.contentFingerprint ||
        knownFailures.failures.length !== parsed.kit.knownCheckFailures.count) fail('CORE_UPGRADE_KNOWN_FAILURES_MISMATCH');
  }
  const expectedPaths = [kitManifestName, 'core-upgrade-kit.mjs', targetManifestName,
    ...(knownFailures ? [knownFailuresName] : []),
    ...parsed.operations.map(item => `payload/${item.path}`)].sort((a, b) => a.localeCompare(b, 'en'));
  if (JSON.stringify(inventoryKitPaths(kitRoot)) !== JSON.stringify(expectedPaths)) fail('CORE_UPGRADE_KIT_EXTRA_FILE');
  return { ...parsed, target, targetRaw, knownFailures, kitManifestSHA256: digest(kitRaw) };
}

function exactExpectedOperations(plan, baseline, target) {
  const base = new Map(baseline.files.map(file => [file.path, file.sha256]));
  const next = new Map(target.files.map(file => [file.path, file.sha256]));
  const actions = new Map(plan.files.map(item => [item.path, item.action]));
  const output = [];
  for (const [relative, toSha256] of next) {
    const action = actions.get(relative);
    if (action === 'ADD') output.push({ action: 'ADD', path: relative, fromSha256: null, toSha256 });
    else if (action === 'REPLACE') output.push({ action: 'REPLACE', path: relative, fromSha256: base.get(relative), toSha256 });
  }
  return output.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

export async function planCoreUpgrade({ repoRoot, kitRoot }) {
  repoRoot = path.resolve(repoRoot); kitRoot = path.resolve(kitRoot);
  rejectLinks(repoRoot, repoRoot); rejectLinks(kitRoot, kitRoot);
  if (exists(path.join(repoRoot, journalName))) fail('CORE_UPGRADE_RECOVERY_REQUIRED');
  const baseline = readStudentManifest(repoRoot), kitFilesValue = kitFiles(kitRoot);
  if (digest(baseline.raw) !== kitFilesValue.kit.from.manifestSha256 ||
      baseline.manifest.contentFingerprint !== kitFilesValue.kit.from.contentFingerprint) fail('CORE_UPGRADE_FROM_RELEASE_MISMATCH');
  assertNoSchemaChange(baseline.files, kitFilesValue.target.files);
  const union = [...baseline.files, ...kitFilesValue.target.files].map(file => file.path);
  const local = localInventory(repoRoot, union);
  const planner = await plannerFor(repoRoot);
  const rawPlan = planner({
    baseline: releaseInventory(baseline, 'from'),
    target: releaseInventory(kitFilesValue.target, 'to'),
    local,
    platform: 'railway',
  });
  const plan = normalizedPlan(rawPlan, baseline, local);
  const expected = exactExpectedOperations(plan, baseline, kitFilesValue.target);
  const declared = kitFilesValue.operations.map(item => ({
    action: item.action, path: item.path, fromSha256: item.fromSha256, toSha256: item.toSha256,
  }));
  const blockers = [...plan.blockers, ...declaredOperationBlockers(plan, local, kitFilesValue.operations)];
  if (JSON.stringify(expected) !== JSON.stringify(declared)) {
    if (!blockers.length) fail('CORE_UPGRADE_OPERATION_PLAN_MISMATCH');
  }
  return {
    status: blockers.length ? 'BLOCKED' : 'READY',
    summaryZh: blockers.length
      ? `升级已停下，没有改任何文件。共有 ${blockers.length} 个需要处理的问题，请看 blockerDetails 里的中文说明。`
      : '计划可以执行。请核对 kitManifestSHA256 与 Owner 公布的值一致后，再运行一次 apply。',
    kitId: kitFilesValue.kit.kitId,
    from: baseline.manifest.contentFingerprint,
    to: kitFilesValue.target.manifest.contentFingerprint,
    operations: kitFilesValue.operations,
    files: plan.files,
    blockers,
    blockerDetails: blockers.map(explainBlocker),
    kitManifestSHA256: kitFilesValue.kitManifestSHA256,
    schemaMigrations: 'FORBIDDEN',
    dataPathsTouched: false,
    requiresHumanApproval: true,
    requiresCleanGitBranch: true,
    writesPerformed: 0,
  };
}

function copyVerified(sourceRoot, sourceRelative, destinationRoot, destinationRelative, expectedSha256) {
  const bytes = readRegular(sourceRoot, sourceRelative, 100_000_000);
  if (digest(bytes) !== expectedSha256) fail('CORE_UPGRADE_PAYLOAD_MISMATCH');
  const destination = within(destinationRoot, destinationRelative);
  rejectLinks(destinationRoot, path.dirname(destination));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, bytes, { flag: 'wx' });
}

function writeJournal(repoRoot, value) {
  const destination = path.join(repoRoot, journalName);
  const bytes = JSON.stringify(value, null, 2) + '\n';
  const handle = fs.openSync(destination, 'wx');
  try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); }
  finally { fs.closeSync(handle); }
}

function readJournal(repoRoot) {
  const raw = readRegular(repoRoot, journalName, 2_000_000);
  let value;
  try { value = JSON.parse(raw); } catch { fail('CORE_UPGRADE_JOURNAL_INVALID'); }
  if (value.schema !== 1 || value.repoRoot !== path.resolve(repoRoot) || !/^[a-z0-9][a-z0-9-]{0,95}$/.test(value.kitId ?? '') ||
      !['PREPARED', 'APPLYING', 'COMMITTED'].includes(value.phase) || !Array.isArray(value.operations) ||
      typeof value.transactionRoot !== 'string') fail('CORE_UPGRADE_JOURNAL_INVALID');
  const expectedParent = path.dirname(path.resolve(repoRoot));
  const transactionRoot = path.resolve(value.transactionRoot);
  if (path.dirname(transactionRoot) !== expectedParent || !path.basename(transactionRoot).startsWith('.nexrep-core-upgrade-')) {
    fail('CORE_UPGRADE_JOURNAL_INVALID');
  }
  return { ...value, transactionRoot };
}

function operationState(repoRoot, transactionRoot, operation) {
  const current = within(repoRoot, operation.path);
  const retired = within(transactionRoot, `retired/${operation.path}`);
  const staged = within(transactionRoot, `staged/${operation.path}`);
  const next = current + '.nexrep-upgrade-next';
  if (next === repoRoot || !next.startsWith(path.resolve(repoRoot) + path.sep)) fail('CORE_UPGRADE_PATH_ESCAPE');
  return { current, retired, staged, next };
}

function assertHashIfPresent(root, relative, expected) {
  const target = within(root, relative);
  rejectLinks(root, target);
  if (!exists(target)) return false;
  if (hashRegular(root, relative) !== expected) fail('CORE_UPGRADE_RECOVERY_CONFLICT');
  return true;
}

export async function beginCoreUpgrade({ repoRoot, kitRoot, approvedKitManifestSHA256 }) {
  const plan = await planCoreUpgrade({ repoRoot, kitRoot });
  if (plan.status !== 'READY') fail('CORE_UPGRADE_BLOCKED');
  if (plan.kitManifestSHA256 !== approvedKitManifestSHA256) fail('CORE_UPGRADE_OWNER_APPROVAL_MISMATCH');
  repoRoot = path.resolve(repoRoot); kitRoot = path.resolve(kitRoot);
  const transactionRoot = path.join(path.dirname(repoRoot), `.nexrep-core-upgrade-${plan.kitId}`);
  if (exists(transactionRoot) || exists(path.join(repoRoot, journalName))) fail('CORE_UPGRADE_RECOVERY_REQUIRED');
  fs.mkdirSync(transactionRoot);
  const kit = kitFiles(kitRoot);
  const operations = [...kit.operations, {
    action: 'REPLACE', path: studentManifestName, fromSha256: kit.kit.from.manifestSha256,
    toSha256: kit.kit.to.manifestSha256, bytes: kit.targetRaw.length, manifestOperation: true,
  }];
  try {
    for (const operation of operations) {
      if (operation.manifestOperation) {
        const destination = within(transactionRoot, `staged/${operation.path}`);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, kit.targetRaw, { flag: 'wx' });
      } else {
        copyVerified(kitRoot, `payload/${operation.path}`, transactionRoot, `staged/${operation.path}`, operation.toSha256);
      }
      const current = within(repoRoot, operation.path);
      if (operation.action === 'REPLACE') {
        if (!exists(current) || hashRegular(repoRoot, operation.path) !== operation.fromSha256) fail('CORE_UPGRADE_LOCAL_CHANGED_AFTER_PREFLIGHT');
      } else if (exists(current)) fail('CORE_UPGRADE_LOCAL_CHANGED_AFTER_PREFLIGHT');
    }
    const journal = { schema: 1, phase: 'PREPARED', repoRoot, kitRoot, kitId: plan.kitId,
      approvedKitManifestSHA256, transactionRoot, operations };
    writeJournal(repoRoot, journal);
    return journal;
  } catch (error) {
    fs.rmSync(transactionRoot, { recursive: true, force: true });
    throw error;
  }
}

export function applyCoreUpgradeOperation(repoRoot, index) {
  repoRoot = path.resolve(repoRoot);
  const journal = readJournal(repoRoot);
  if (!Number.isInteger(index) || index < 0 || index >= journal.operations.length) fail('CORE_UPGRADE_OPERATION_INDEX_INVALID');
  if (journal.phase === 'COMMITTED') fail('CORE_UPGRADE_ALREADY_COMMITTED');
  const operation = journal.operations[index], state = operationState(repoRoot, journal.transactionRoot, operation);
  rejectLinks(journal.transactionRoot, state.staged);
  if (!exists(state.staged) || hashRegular(journal.transactionRoot, `staged/${operation.path}`) !== operation.toSha256) {
    fail('CORE_UPGRADE_STAGED_PAYLOAD_INVALID');
  }
  if (exists(state.current) && hashRegular(repoRoot, operation.path) === operation.toSha256 &&
      (operation.action === 'ADD' || exists(state.retired))) return journal;
  if (exists(state.next)) fail('CORE_UPGRADE_RECOVERY_REQUIRED');
  fs.mkdirSync(path.dirname(state.current), { recursive: true });
  fs.copyFileSync(state.staged, state.next, fs.constants.COPYFILE_EXCL);
  if (digest(fs.readFileSync(state.next)) !== operation.toSha256) fail('CORE_UPGRADE_STAGED_PAYLOAD_INVALID');
  if (operation.action === 'REPLACE') {
    if (!exists(state.current) || hashRegular(repoRoot, operation.path) !== operation.fromSha256) fail('CORE_UPGRADE_LOCAL_CHANGED_DURING_APPLY');
    fs.mkdirSync(path.dirname(state.retired), { recursive: true });
    fs.copyFileSync(state.current, state.retired, fs.constants.COPYFILE_EXCL);
    if (digest(fs.readFileSync(state.retired)) !== operation.fromSha256) fail('CORE_UPGRADE_RETIRE_VERIFY_FAILED');
    fs.rmSync(state.current);
  } else if (exists(state.current)) fail('CORE_UPGRADE_LOCAL_CHANGED_DURING_APPLY');
  fs.copyFileSync(state.next, state.current, fs.constants.COPYFILE_EXCL);
  if (hashRegular(repoRoot, operation.path) !== operation.toSha256) fail('CORE_UPGRADE_INSTALL_VERIFY_FAILED');
  fs.rmSync(state.next);
  return journal;
}

function cleanupCommitted(repoRoot, journal) {
  const manifest = readStudentManifest(repoRoot);
  const expected = journal.operations.at(-1);
  if (expected.path !== studentManifestName || digest(manifest.raw) !== expected.toSha256) fail('CORE_UPGRADE_COMMIT_VERIFY_FAILED');
  const journalPath = path.join(repoRoot, journalName);
  if (exists(journalPath)) fs.rmSync(journalPath);
  if (exists(journal.transactionRoot)) fs.rmSync(journal.transactionRoot, { recursive: true, force: true });
}

export function recoverCoreUpgrade(repoRoot) {
  repoRoot = path.resolve(repoRoot);
  const journal = readJournal(repoRoot);
  if (journal.phase === 'COMMITTED') {
    cleanupCommitted(repoRoot, journal);
    return { status: 'COMMITTED_CLEANUP_COMPLETED', kitId: journal.kitId, writesPerformed: 0 };
  }
  for (const operation of [...journal.operations].reverse()) {
    const state = operationState(repoRoot, journal.transactionRoot, operation);
    const retiredRelative = `retired/${operation.path}`;
    const currentExists = exists(state.current), retiredExists = exists(state.retired), nextExists = exists(state.next);
    if (nextExists) fs.rmSync(state.next);
    if (retiredExists) {
      assertHashIfPresent(journal.transactionRoot, retiredRelative, operation.fromSha256);
      if (currentExists) {
        const currentHash = hashRegular(repoRoot, operation.path);
        if (currentHash === operation.fromSha256) {
          fs.rmSync(state.retired);
          continue;
        }
        if (currentHash !== operation.toSha256 && !nextExists) fail('CORE_UPGRADE_RECOVERY_CONFLICT');
        fs.rmSync(state.current);
      }
      fs.mkdirSync(path.dirname(state.current), { recursive: true });
      fs.copyFileSync(state.retired, state.current, fs.constants.COPYFILE_EXCL);
      if (hashRegular(repoRoot, operation.path) !== operation.fromSha256) fail('CORE_UPGRADE_ROLLBACK_VERIFY_FAILED');
      fs.rmSync(state.retired);
    } else if (operation.action === 'ADD' && currentExists) {
      if (hashRegular(repoRoot, operation.path) !== operation.toSha256 && !nextExists) fail('CORE_UPGRADE_RECOVERY_CONFLICT');
      fs.rmSync(state.current);
    } else if (operation.action === 'REPLACE' && currentExists && hashRegular(repoRoot, operation.path) !== operation.fromSha256) {
      fail('CORE_UPGRADE_RECOVERY_CONFLICT');
    } else if (operation.action === 'REPLACE' && !currentExists) fail('CORE_UPGRADE_RECOVERY_CONFLICT');
  }
  const restored = readStudentManifest(repoRoot);
  const manifestOperation = journal.operations.at(-1);
  if (digest(restored.raw) !== manifestOperation.fromSha256) fail('CORE_UPGRADE_ROLLBACK_VERIFY_FAILED');
  fs.rmSync(journal.transactionRoot, { recursive: true, force: true });
  fs.rmSync(path.join(repoRoot, journalName));
  return { status: 'ROLLED_BACK', kitId: journal.kitId, dataPathsTouched: false };
}

export async function applyCoreUpgrade({ repoRoot, kitRoot, approvedKitManifestSHA256, checkpoint }) {
  repoRoot = path.resolve(repoRoot);
  // An earlier interrupted transaction is only handled by an explicit recover.
  // Apply must not touch it, so the student sees RECOVERY_REQUIRED, not a rollback message.
  if (exists(path.join(repoRoot, journalName))) fail('CORE_UPGRADE_RECOVERY_REQUIRED');
  let journal;
  try {
    journal = await beginCoreUpgrade({ repoRoot, kitRoot, approvedKitManifestSHA256 });
    for (let index = 0; index < journal.operations.length; index += 1) {
      applyCoreUpgradeOperation(repoRoot, index);
      await checkpoint?.({ index, path: journal.operations[index].path });
    }
    journal = readJournal(repoRoot);
    cleanupCommitted(repoRoot, journal);
    return { status: 'APPLIED', kitId: journal.kitId, from: journal.operations.at(-1).fromSha256,
      to: journal.operations.at(-1).toSha256, operations: journal.operations.length - 1,
      schemaMigrations: 'FORBIDDEN', dataPathsTouched: false };
  } catch (error) {
    if (exists(path.join(repoRoot, journalName))) {
      try { recoverCoreUpgrade(repoRoot); }
      catch { fail('CORE_UPGRADE_ROLLBACK_FAILED'); }
      fail('CORE_UPGRADE_APPLY_ROLLED_BACK');
    }
    throw error;
  }
}

export async function createCoreUpgradeKit({ fromRoot, toRoot, outputRoot, fromLabel = 'build-fix', toLabel = 'upgrade-kit-mvp',
  knownFailuresPath }) {
  fromRoot = path.resolve(fromRoot); toRoot = path.resolve(toRoot); outputRoot = path.resolve(outputRoot);
  if (exists(outputRoot)) fail('CORE_UPGRADE_OUTPUT_EXISTS');
  rejectLinks(fromRoot, fromRoot); rejectLinks(toRoot, toRoot);
  const baseline = readStudentManifest(fromRoot), target = readStudentManifest(toRoot);
  let knownRaw = null;
  if (knownFailuresPath !== undefined) {
    const file = path.resolve(knownFailuresPath);
    knownRaw = readRegular(path.dirname(file), path.basename(file));
    // The list must come from the exact release this kit installs.
    if (validateKnownFailuresBytes(knownRaw).contentFingerprint !== target.manifest.contentFingerprint) {
      fail('CORE_UPGRADE_KNOWN_FAILURES_MISMATCH');
    }
  }
  assertNoSchemaChange(baseline.files, target.files);
  const planner = await plannerFor(toRoot);
  const rawPlan = planner({ baseline: releaseInventory(baseline, fromLabel), target: releaseInventory(target, toLabel),
    local: baseline.files, platform: 'railway' });
  const plan = normalizedPlan(rawPlan, baseline, baseline.files);
  if (plan.blockers.length) fail('CORE_UPGRADE_CREATE_BLOCKED');
  const base = new Map(baseline.files.map(file => [file.path, file.sha256]));
  const targetMap = new Map(target.files.map(file => [file.path, file.sha256]));
  for (const relative of base.keys()) {
    if (!targetMap.has(relative) && !alwaysStudentOwned(relative)) fail('CORE_UPGRADE_REMOVAL_FORBIDDEN');
  }
  const planned = new Map(plan.files.map(item => [item.path, item.action]));
  const operations = [];
  fs.mkdirSync(outputRoot);
  try {
    for (const file of target.files) {
      const action = planned.get(file.path);
      if (!['ADD', 'REPLACE'].includes(action)) continue;
      const bytes = readRegular(toRoot, file.path, 100_000_000);
      if (digest(bytes) !== file.sha256) fail('CORE_UPGRADE_TARGET_CHANGED');
      const output = within(outputRoot, `payload/${file.path}`);
      fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, bytes, { flag: 'wx' });
      operations.push({ action, path: file.path, fromSha256: action === 'ADD' ? null : base.get(file.path),
        toSha256: file.sha256, bytes: bytes.length });
    }
    operations.sort((a, b) => a.path.localeCompare(b.path, 'en'));
    const targetManifestOutput = within(outputRoot, targetManifestName);
    fs.writeFileSync(targetManifestOutput, target.raw, { flag: 'wx' });
    const kitId = `core-${baseline.manifest.contentFingerprint.slice(0, 12)}-to-${target.manifest.contentFingerprint.slice(0, 12)}`;
    const runnerBytes = fs.readFileSync(fileURLToPath(import.meta.url));
    const kit = { schemaVersion: '1.0.0', kitId, mode: 'CODE_ONLY_NO_SCHEMA_MIGRATION', contractVersion,
      ownerApprovalRequired: true, publisherSignatureVerified: false,
      runnerSha256: digest(runnerBytes),
      from: { label: fromLabel, contentFingerprint: baseline.manifest.contentFingerprint,
        manifestSha256: digest(baseline.raw), fileCount: baseline.files.length },
      to: { label: toLabel, contentFingerprint: target.manifest.contentFingerprint,
        manifestSha256: digest(target.raw), fileCount: target.files.length },
      migrations: migrationDeclarations(target.files), payloadFingerprint: operationFingerprint(operations), operations,
      protectedData: ['/data', 'license', 'brain', 'crm', 'memory', 'api-config', 'provider-vault'],
      knownCheckFailures: knownRaw ? { sha256: digest(knownRaw), count: validateKnownFailuresBytes(knownRaw).failures.length } : null,
    };
    if (knownRaw) fs.writeFileSync(within(outputRoot, knownFailuresName), knownRaw, { flag: 'wx' });
    fs.writeFileSync(within(outputRoot, kitManifestName), JSON.stringify(kit, null, 2) + '\n', { flag: 'wx' });
    fs.writeFileSync(within(outputRoot, 'core-upgrade-kit.mjs'), runnerBytes, { flag: 'wx' });
    return { status: 'CREATED', kitId, operations: operations.length, from: kit.from, to: kit.to,
      kitManifestSHA256: hashRegular(outputRoot, kitManifestName), payloadFingerprint: kit.payloadFingerprint,
      knownCheckFailures: kit.knownCheckFailures, schemaMigrations: 'FORBIDDEN', dataPathsTouched: false };
  } catch (error) {
    fs.rmSync(outputRoot, { recursive: true, force: true });
    throw error;
  }
}

// ---- `npm run check` against the kit's known-failure list ----
// `npm run check` chains its steps with &&, so the first failing step hides every
// later one. record and check run the same four steps one by one, with one parser.
const checkSteps = ['typecheck', 'test', 'test:cloud-build', 'test:student-core-upgrade'];
const checkScript = checkSteps.map(step => step === 'test' ? 'npm test' : `npm run ${step}`).join(' && ');

// A known failure is "step|file|test name|cause:<16 hex>" (typecheck: "typecheck|file|TS code: message").
const causeNone = 'cause:NONE';
const knownFailureId = /^(?:typecheck\|[^|\n]+\|TS\d+: [^\n]*|(?:test|test:cloud-build|test:student-core-upgrade)\|[^|\n]+\|[^\n]+\|cause:[0-9a-f]{16})$/;
const nodePlatforms = ['aix', 'android', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos', 'win32'];
const thisEnvironment = () => ({ node: process.version, platform: process.platform });
const nodeMajor = version => Number(/^v(\d+)\./.exec(version)?.[1] ?? NaN);

function validateKnownFailuresBytes(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { fail('CORE_UPGRADE_KNOWN_FAILURES_INVALID'); }
  const failures = value?.failures, environment = value?.environment;
  if (value?.schemaVersion !== '2.0.0' || value.kind !== 'NEXREP_KNOWN_CHECK_FAILURES' ||
      !/^[a-f0-9]{64}$/.test(value.contentFingerprint ?? '') || value.checkScript !== checkScript ||
      !environment || typeof environment !== 'object' || Object.keys(environment).sort().join() !== 'node,platform' ||
      !/^v\d+\.\d+\.\d+$/.test(environment.node ?? '') || !nodePlatforms.includes(environment.platform) ||
      !Array.isArray(failures) || failures.length > 5000 ||
      failures.some(id => typeof id !== 'string' || id.length > 2000 || !knownFailureId.test(id)) ||
      JSON.stringify(failures) !== JSON.stringify([...new Set(failures)].sort())) fail('CORE_UPGRADE_KNOWN_FAILURES_INVALID');
  return value;
}

// The cause is a hash of the error type and code, the normalized assertion message and the
// first stack frame in the repo's own code. Line numbers, timings, ids, hashes and this
// machine's paths are left out, so the same failure matches on the teacher's clean release
// and on the student's machine, while the same test failing for another reason does not.
// The hash keeps test output (which may hold data) out of the list.
function failureNormalizer(repoRoot) {
  const root = path.resolve(repoRoot);
  // This machine's own paths, longest first: they differ between the teacher and the student.
  const machine = [[root, ''], [process.execPath, '<NODE>'], [os.tmpdir(), '<TMP>/'], [os.homedir(), '<HOME>/']]
    .flatMap(([value, label]) => [value, pathToFileURL(value).href].map(item =>
      [item.replaceAll('\\', '/').toLowerCase().replace(/\/?$/, label === '<NODE>' ? '' : '/'), label]))
    .sort((a, b) => b[0].length - a[0].length);
  const strip = value => {
    let out = String(value).replaceAll('\\', '/');
    for (const [prefix, label] of machine) {
      let index;
      while ((index = out.toLowerCase().indexOf(prefix)) >= 0) out = out.slice(0, index) + label + out.slice(index + prefix.length);
    }
    // A temporary folder's name ends in random characters.
    return out.replace(/<TMP>\/[^/'"\n]+/g, '<TMP>/<DIR>');
  };
  const message = line => strip(line)
    .replace(/file:\/\/\/[^\s'")]+/g, '<PATH>')
    .replace(/\b[A-Za-z]:\/[^\s'")]+/g, '<PATH>')
    .replace(/(^|[\s'"(])\/(?:tmp|var|private|home|Users|root|opt|mnt)\/[^\s'")]+/g, '$1<PATH>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<HEX>')
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<TIME>')
    .replace(/\b\d+(?:\.\d+)?ms\b/g, '<MS>')
    .replace(/\b\d{5,}\b/g, '<N>')
    .replace(/\s+/g, ' ').trim();
  return { strip, message };
}

const errorHeader = /^([A-Za-z_$][\w$.]*)(?: \[([A-Z][A-Z0-9_]*)\])?: (.*)$/;
const stackFrame = /^at (?:(.+?) \((.+?)\)|(.+?))(?: \{)?$/;

/** Root cause of one failure from its error lines, or null when none can be read. */
// Node prints an error's cause as "[cause]: Error: …" (nested causes the same way) and an
// AggregateError's errors inside "[errors]: [ … ]", each with its own `code: '…'` property.
const innerCause = /^\[cause\]: (.*)$/;
const codeProperty = /^code: '([^'\n]{1,80})',?$/;

function failureCause(lines, normalize) {
  const body = lines.map(line => line.trim());
  const start = body.findIndex(line => errorHeader.test(line));
  if (start < 0) return null;
  const [, type, code = '', first] = body[start].match(errorHeader);
  const parts = [normalize.message(first)];
  const outer = { property: '' }, chain = [];
  let current = outer, frame = '', inStack = false, inErrors = false;
  for (const line of body.slice(start + 1)) {
    const at = line.match(stackFrame);
    if (at) {
      inStack = true;
      const location = normalize.strip(at[2] ?? at[3]).replace(/(?::\d+){1,2}$/, '');
      // The first frame of the outer error in the repo's own code.
      if (current === outer && !frame && !/^(?:node:|evalmachine|<anonymous>$|native$|<|[A-Za-z]:\/|\/|file:)|\/node_modules\//.test(location)) {
        frame = `${(at[1] ?? '').replace(/^async /, '')} ${location}`.trim();
      }
      continue;
    }
    if (line.startsWith('[errors]: [')) { inStack = inErrors = true; continue; }
    const inner = line.match(innerCause);
    const header = inner ? inner[1].match(errorHeader) : inErrors ? line.match(errorHeader) : null;
    if (inner || header) {
      inStack = true;
      // The inner error's type, code and message are part of the cause: "fetch failed" because of
      // ECONNREFUSED is not the same failure as "fetch failed" because of an expired certificate.
      if (chain.length < 6) {
        current = header ? { type: header[1], code: header[2] ?? '', property: '', message: normalize.message(header[3]).slice(0, 200) }
          : { type: '', code: '', property: '', message: normalize.message(inner[1]).slice(0, 200) };
        chain.push(current);
      }
      continue;
    }
    const property = line.match(codeProperty);
    if (property) { if (!current.property) current.property = property[1]; continue; }
    if (inStack || /^(?:generatedMessage|actual|expected|operator|diff):|^[{}\]]$/.test(line)) continue;
    if (line && parts.length < 8) parts.push(normalize.message(line).slice(0, 200));
  }
  const causes = chain.map(item => `cause ${item.type} ${item.code} ${item.property} ${item.message}`);
  return digest(Buffer.from([type, code, outer.property, ...parts, frame, ...causes].join('\n'), 'utf8')).slice(0, 16);
}

// One id per failure (see knownFailureId). When no cause can be read the id ends in
// cause:NONE: it is never accepted in a list and always counts as a new failure.
export function parseCheckFailures(step, output, exitCode, repoRoot) {
  const text = String(output).replace(/\r\n/g, '\n');
  const normalize = failureNormalizer(repoRoot);
  const where = value => normalize.strip(value.trim());
  const ids = new Set();
  if (step === 'typecheck') {
    for (const line of text.split('\n')) {
      const found = line.match(/^(.+?)\(\d+,\d+\): error (TS\d+): (.*)$/) ?? line.match(/^(.+?):\d+:\d+ - error (TS\d+): (.*)$/);
      if (found) ids.add(`${step}|${where(found[1])}|${found[2]}: ${found[3].trim()}`);
    }
  } else {
    const start = text.lastIndexOf('✖ failing tests:');
    if (start >= 0) {
      const before = text.slice(0, start).split('\n');
      // A file that fails as a whole only says 'test failed' in the summary; its error was
      // printed just before its own ✖ line during the run (stderr is merged into stdout).
      const runBlock = raw => {
        const end = before.findIndex(line => line.startsWith(`✖ ${raw} (`));
        if (end < 0) return [];
        let begin = end - 1;
        while (begin >= 0 && !/^\s*(?:✔|✖|ℹ|▶|﹣) /.test(before[begin])) begin -= 1;
        return before.slice(begin + 1, end);
      };
      let location = 'UNKNOWN_LOCATION', current = null;
      const finish = () => {
        if (!current) return;
        const cause = failureCause(current.body, normalize) ?? (current.file ? failureCause(runBlock(current.raw), normalize) : null);
        ids.add(`${step}|${current.location}|${current.name}|${cause ? `cause:${cause}` : causeNone}`);
        current = null;
      };
      for (const line of text.slice(start).split('\n').slice(1)) {
        const at = line.match(/^test at (.+?):\d+:\d+\s*$/);
        if (at) { finish(); location = where(at[1]); continue; }
        const failed = line.match(/^✖ (.+?)(?: \(\d+(?:\.\d+)?ms\))?\s*$/);
        if (failed) {
          finish();
          // A file that fails as a whole is named by its path, with the OS's separators.
          const file = /[\\/]/.test(failed[1]) && /\.[cm]?[jt]s$/.test(failed[1]);
          current = { location, raw: failed[1], file, name: file ? where(failed[1]) : failed[1], body: [] };
          location = 'UNKNOWN_LOCATION';
          continue;
        }
        if (current) current.body.push(line);
      }
      finish();
    }
  }
  if (exitCode !== 0 && !ids.size) ids.add(`${step}|EXIT_NONZERO_NO_PARSED_FAILURE`);
  return [...ids].sort();
}

const unreadable = id => id.endsWith(`|${causeNone}`) || id.endsWith('|EXIT_NONZERO_NO_PARSED_FAILURE');

function runCheckStep(repoRoot, step) {
  // `step` is always one of the fixed checkSteps, so the command string has no outside input.
  if (!checkSteps.includes(step)) fail('CORE_UPGRADE_CHECK_STEP_INVALID');
  // 2>&1 keeps a crashed test file's error next to its ✖ line, where the parser reads it.
  const result = spawnSync(`${step === 'test' ? 'npm test' : `npm run ${step}`} 2>&1`, {
    cwd: repoRoot, encoding: 'utf8', shell: true, windowsHide: true,
    maxBuffer: 512 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  if (result.error) return { exitCode: -1, output: `${result.error.code ?? 'CHECK_STEP_SPAWN_FAILED'}\n` };
  return { exitCode: result.status ?? -1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function outsideRepo(repoRoot, target) {
  const relative = path.relative(repoRoot, target);
  return relative !== '' && (relative.startsWith('..') || path.isAbsolute(relative));
}

function checkPreconditions(repoRoot, logsRoot) {
  repoRoot = path.resolve(repoRoot);
  rejectLinks(repoRoot, repoRoot);
  if (exists(path.join(repoRoot, journalName))) fail('CORE_UPGRADE_RECOVERY_REQUIRED');
  const manifest = readStudentManifest(repoRoot);
  let scripts;
  try { scripts = JSON.parse(readRegular(repoRoot, 'package.json')).scripts; } catch { fail('CORE_UPGRADE_CHECK_SCRIPT_CHANGED'); }
  if (scripts?.check !== checkScript) fail('CORE_UPGRADE_CHECK_SCRIPT_CHANGED');
  if (!exists(path.join(repoRoot, 'node_modules'))) fail('CORE_UPGRADE_CHECK_DEPENDENCIES_MISSING');
  if (typeof logsRoot !== 'string' || !logsRoot) fail('CORE_UPGRADE_CHECK_LOGS_INVALID');
  logsRoot = path.resolve(logsRoot);
  if (exists(logsRoot) || !outsideRepo(repoRoot, logsRoot) || !exists(path.dirname(logsRoot))) fail('CORE_UPGRADE_CHECK_LOGS_INVALID');
  return { repoRoot, logsRoot, manifest };
}

async function runCheckSteps(repoRoot, logsRoot, runStep) {
  fs.mkdirSync(logsRoot);
  const steps = {}, failures = new Set();
  for (const step of checkSteps) {
    const { exitCode, output } = await runStep(repoRoot, step);
    fs.writeFileSync(path.join(logsRoot, `${step.replaceAll(':', '-')}.log`), String(output), { flag: 'wx' });
    const found = parseCheckFailures(step, output, exitCode, repoRoot);
    steps[step] = { exitCode, failures: found.length };
    for (const id of found) failures.add(id);
  }
  return { steps, failures: [...failures].sort() };
}

// Teacher side: run on the clean, sealed target release (a git repo, deps linked),
// then pass the output to `create --known-failures`.
export async function recordKnownCheckFailures({ repoRoot, outputPath, logsRoot, runStep = runCheckStep, environment = thisEnvironment() }) {
  const ready = checkPreconditions(repoRoot, logsRoot);
  if (typeof outputPath !== 'string' || !outputPath) fail('CORE_UPGRADE_CHECK_OUTPUT_INVALID');
  outputPath = path.resolve(outputPath);
  if (exists(outputPath) || !outsideRepo(ready.repoRoot, outputPath)) fail('CORE_UPGRADE_CHECK_OUTPUT_INVALID');
  const result = await runCheckSteps(ready.repoRoot, ready.logsRoot, runStep);
  // A failure without a readable cause cannot be matched later; fix it first.
  const unparsed = result.failures.filter(unreadable);
  if (unparsed.length) {
    const error = new Error('CORE_UPGRADE_CHECK_RECORD_UNPARSED');
    error.unparsed = unparsed;
    throw error;
  }
  const value = { schemaVersion: '2.0.0', kind: 'NEXREP_KNOWN_CHECK_FAILURES',
    contentFingerprint: ready.manifest.manifest.contentFingerprint, checkScript,
    environment: { node: environment.node, platform: environment.platform }, steps: result.steps, failures: result.failures };
  validateKnownFailuresBytes(JSON.stringify(value));
  fs.writeFileSync(outputPath, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  return { status: 'RECORDED', output: outputPath, sha256: digest(fs.readFileSync(outputPath)),
    contentFingerprint: value.contentFingerprint, environment: value.environment, failures: result.failures.length,
    steps: result.steps, logs: ready.logsRoot };
}

// Each check run leaves its own record in its own (new) --logs folder, so the first run is never overwritten.
const checkResultName = 'check-result.json';
const checkResultKind = 'NEXREP_CORE_UPGRADE_CHECK_RESULT';

/**
 * The first run's record, when this is the one allowed rerun. It must be a first run of this kit on this
 * repo that asked for a rerun; a passed run, a rerun or another kit's record is refused.
 */
function readPreviousCheck(previousLogsRoot, ready, kit) {
  if (typeof previousLogsRoot !== 'string' || !previousLogsRoot) fail('CORE_UPGRADE_CHECK_PREVIOUS_INVALID');
  const root = path.resolve(previousLogsRoot);
  if (!exists(root) || !outsideRepo(ready.repoRoot, root) || root === ready.logsRoot) fail('CORE_UPGRADE_CHECK_PREVIOUS_INVALID');
  let raw, value;
  try { raw = readRegular(root, checkResultName); value = JSON.parse(raw); } catch { fail('CORE_UPGRADE_CHECK_PREVIOUS_INVALID'); }
  if (value?.kind !== checkResultKind || value.attempt !== 1 || value.status !== 'RERUN_REQUIRED' ||
      value.kitManifestSHA256 !== kit.kitManifestSHA256 || value.contentFingerprint !== ready.manifest.manifest.contentFingerprint ||
      !Array.isArray(value.newFailures) || !value.newFailures.length ||
      !/^[a-f0-9]{64}$/.test(value.inputFingerprint?.sha256 ?? '') || typeof value.environment?.node !== 'string') fail('CORE_UPGRADE_CHECK_PREVIOUS_INVALID');
  return { root, value, sha256: digest(raw) };
}

const quote = value => /[\s"]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
// Written into the first run's folder when the rerun starts: a first record can be used only once.
const rerunClaimName = 'rerun-claimed.json';

/**
 * What a check actually checks: every source and test file of the repo, taken before the steps run.
 * In a git repo these are the tracked files plus untracked files that are not ignored (so ignored test
 * output does not count); otherwise every file except node_modules/ and .git/. A rerun must see the
 * exact same files and bytes, so "rerun once, as it was" cannot be a rerun of changed code.
 */
function checkInputFingerprint(repoRoot) {
  let files, method;
  if (exists(path.join(repoRoot, '.git'))) {
    const listed = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: repoRoot, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (listed.error || listed.status !== 0) fail('CORE_UPGRADE_CHECK_INPUT_UNREADABLE');
    files = listed.stdout.split('\0').filter(Boolean);
    method = 'git';
  } else {
    files = [];
    const walk = relative => {
      for (const entry of fs.readdirSync(path.join(repoRoot, ...relative.split('/').filter(Boolean)), { withFileTypes: true })) {
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        if (!relative && (entry.name === 'node_modules' || entry.name === '.git')) continue;
        if (entry.isDirectory()) walk(child); else files.push(child);
      }
    };
    walk('');
    method = 'walk';
  }
  files = [...new Set(files)].filter(file => file !== 'node_modules' && !file.startsWith('node_modules/')).sort();
  const lines = files.map(file => {
    const target = path.join(repoRoot, ...file.split('/'));
    let hash;
    try { const stat = fs.lstatSync(target); hash = stat.isFile() ? digest(fs.readFileSync(target)) : stat.isSymbolicLink() ? 'LINK' : 'OTHER'; }
    catch { hash = 'MISSING'; }
    return `${file}\0${hash}\n`;
  });
  return { method, files: files.length, sha256: digest(Buffer.from(lines.join(''), 'utf8')) };
}

// Student side, after apply: every failure must be on the kit's known list.
// A first run with new failures asks for one rerun in a new --logs folder (some failures are one-off, for
// example a crashed Node process); only new failures on that rerun mean stop and contact the teacher.
export async function checkUpgradedRepo({ repoRoot, kitRoot, logsRoot, previousLogsRoot, runStep = runCheckStep, environment = thisEnvironment() }) {
  const kit = kitFiles(path.resolve(kitRoot));
  const ready = checkPreconditions(repoRoot, logsRoot);
  if (digest(ready.manifest.raw) !== kit.kit.to.manifestSha256 ||
      ready.manifest.manifest.contentFingerprint !== kit.kit.to.contentFingerprint) fail('CORE_UPGRADE_CHECK_NOT_UPGRADED');
  const previous = previousLogsRoot === undefined ? null : readPreviousCheck(previousLogsRoot, ready, kit);
  // Error texts and some failures depend on the Node major version and the OS: a list made
  // elsewhere cannot be compared, so stop before running anything.
  const listEnvironment = kit.knownFailures?.environment ?? null;
  if (listEnvironment && (nodeMajor(environment.node) !== nodeMajor(listEnvironment.node) || environment.platform !== listEnvironment.platform)) {
    const error = new Error('CORE_UPGRADE_CHECK_ENVIRONMENT_MISMATCH');
    error.listEnvironment = listEnvironment;
    error.thisEnvironment = { node: environment.node, platform: environment.platform };
    throw error;
  }
  const inputFingerprint = checkInputFingerprint(ready.repoRoot);
  if (previous) {
    // "Rerun once, as it was": the fixed folder, the same Node major and OS, the same files, and only once.
    if (ready.logsRoot !== `${previous.root}-rerun`) fail('CORE_UPGRADE_CHECK_RERUN_LOGS_INVALID');
    if (nodeMajor(previous.value.environment.node) !== nodeMajor(environment.node) || previous.value.environment.platform !== environment.platform) {
      fail('CORE_UPGRADE_CHECK_RERUN_ENVIRONMENT_MISMATCH');
    }
    if (JSON.stringify(previous.value.inputFingerprint) !== JSON.stringify(inputFingerprint)) fail('CORE_UPGRADE_CHECK_RERUN_INPUT_CHANGED');
    try {
      fs.writeFileSync(path.join(previous.root, rerunClaimName), JSON.stringify({ rerunLogs: ready.logsRoot,
        firstResultSha256: previous.sha256, inputFingerprint }, null, 2) + '\n', { flag: 'wx' });
    } catch (error) {
      if (error?.code === 'EEXIST') fail('CORE_UPGRADE_CHECK_PREVIOUS_ALREADY_USED');
      throw error;
    }
  }
  const known = kit.knownFailures?.failures ?? [];
  const result = await runCheckSteps(ready.repoRoot, ready.logsRoot, runStep);
  const knownSet = new Set(known), seen = new Set(result.failures);
  const newFailures = result.failures.filter(id => unreadable(id) || !knownSet.has(id));
  const unreadableFailures = newFailures.filter(unreadable).length;
  const attempt = previous ? 2 : 1;
  const status = !newFailures.length ? (result.failures.length ? 'PASS_WITH_KNOWN_FAILURES' : 'PASS')
    : attempt === 1 ? 'RERUN_REQUIRED' : 'NEW_FAILURES';
  const rerunLogs = `${ready.logsRoot}-rerun`;
  const rerunCommand = status === 'RERUN_REQUIRED'
    ? `node ${quote(path.join(path.resolve(kitRoot), 'core-upgrade-kit.mjs'))} check --repo ${quote(ready.repoRoot)} --kit ${quote(path.resolve(kitRoot))} --logs ${quote(rerunLogs)} --previous-logs ${quote(ready.logsRoot)}`
    : null;
  const firstNew = new Set(previous?.value.newFailures ?? []);
  const repeatedNewFailures = previous ? newFailures.filter(id => firstNew.has(id)) : [];
  const noList = kit.knownFailures ? '' : '这个升级包没有已知失败清单，所以任何失败都算新失败。';
  const noCause = unreadableFailures ? `其中 ${unreadableFailures} 个读不出失败原因，一律算新失败。` : '';
  const passedOnRerun = attempt === 2 && !newFailures.length;
  const rerunNote = passedOnRerun ? `第一次检查的 ${previous.value.newFailures.length} 个新失败，这次重跑没有再出现，按规定视为通过。第一次的记录保留在 ${previous.root}。` : '';
  const summaryZh = {
    RERUN_REQUIRED: `出现 ${newFailures.length} 个已知失败清单以外的新失败。${noCause}${noList}有些失败是偶发的，所以请先原样再跑一次检查：不要改任何文件，用新的 --logs 文件夹，复制这一行执行：${rerunCommand}。这一次的记录会保留在 ${ready.logsRoot}，不会被覆盖。在重跑结果出来之前，不准记成 PASS，也不要 Commit、Push 或部署。`,
    NEW_FAILURES: `重跑后仍有 ${newFailures.length} 个已知失败清单以外的新失败（其中 ${repeatedNewFailures.length} 个和第一次相同）。${noCause}${noList}请停下：不要 Commit、Push 或部署，不准记成 PASS。把 newFailures 的第一条，以及两次的 logs 文件夹（${previous?.root ?? ''}、${ready.logsRoot}）交给老师。`,
    PASS_WITH_KNOWN_FAILURES: `${rerunNote}所有 ${result.failures.length} 个失败都在升级包的已知失败清单内（测试和失败原因都相同），按规定算通过，可以继续。`,
    PASS: `${rerunNote}四项检查全部通过，可以继续。`,
  }[status];
  const record = { schemaVersion: '1.0.0', kind: checkResultKind, attempt, status,
    kitManifestSHA256: kit.kitManifestSHA256, contentFingerprint: ready.manifest.manifest.contentFingerprint,
    environment: { node: environment.node, platform: environment.platform }, inputFingerprint, steps: result.steps, failures: result.failures.length,
    newFailures, ...(previous ? { previousLogs: previous.root, previousResultSha256: previous.sha256, previousNewFailures: previous.value.newFailures } : {}) };
  fs.writeFileSync(path.join(ready.logsRoot, checkResultName), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  return { status, summaryZh, attempt, newFailures, failures: result.failures.length, unreadableFailures,
    ...(rerunCommand ? { rerunCommand, rerunLogs } : {}),
    ...(previous ? { previousLogs: previous.root, previousNewFailures: previous.value.newFailures, repeatedNewFailures, passedOnRerun } : {}),
    knownFailuresSeen: result.failures.length - newFailures.length, knownFailuresNotSeen: known.filter(id => !seen.has(id)),
    knownListPresent: Boolean(kit.knownFailures), knownListEnvironment: listEnvironment,
    thisEnvironment: { node: environment.node, platform: environment.platform }, steps: result.steps, logs: ready.logsRoot,
    record: path.join(ready.logsRoot, checkResultName), dataPathsTouched: false };
}

function argumentsMap(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index], value = args[index + 1];
    if (!key?.startsWith('--') || !value || values.has(key)) fail('CORE_UPGRADE_ARGUMENTS_INVALID');
    values.set(key, value);
  }
  return values;
}

async function cli() {
  const [command, ...args] = process.argv.slice(2), values = argumentsMap(args);
  if (command === 'create') return createCoreUpgradeKit({ fromRoot: values.get('--from'), toRoot: values.get('--to'),
    outputRoot: values.get('--output'), fromLabel: values.get('--from-label'), toLabel: values.get('--to-label'),
    knownFailuresPath: values.get('--known-failures') });
  if (command === 'plan') return planCoreUpgrade({ repoRoot: values.get('--repo'), kitRoot: values.get('--kit') });
  if (command === 'apply') return applyCoreUpgrade({ repoRoot: values.get('--repo'), kitRoot: values.get('--kit'),
    approvedKitManifestSHA256: values.get('--approve-manifest-sha256') });
  if (command === 'recover') return recoverCoreUpgrade(values.get('--repo'));
  if (command === 'check-record') return recordKnownCheckFailures({ repoRoot: values.get('--repo'),
    outputPath: values.get('--output'), logsRoot: values.get('--logs') });
  if (command === 'check') return checkUpgradedRepo({ repoRoot: values.get('--repo'), kitRoot: values.get('--kit'),
    logsRoot: values.get('--logs'), previousLogsRoot: values.get('--previous-logs') });
  fail('CORE_UPGRADE_COMMAND_INVALID');
}

// First stderr line stays the fixed error code; the second line is a plain-Chinese hint.
const errorHelpZh = {
  CORE_UPGRADE_FROM_RELEASE_MISMATCH: '你的系统不是这个升级包的起点版本。不要改 Manifest；请核对仓库、分支和版本，然后找老师。',
  CORE_UPGRADE_OWNER_APPROVAL_MISMATCH: '你输入的 SHA-256 与升级包里 core-upgrade-kit.json 的 SHA-256 不一致。不要继续，请核对 Owner 公布的值。',
  CORE_UPGRADE_BLOCKED: '计划不是 READY，没有改任何文件。请先运行 plan，按 blockerDetails 的中文说明处理。',
  CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN: '这个包会改变数据库结构，代码升级包不允许。不要继续，请找老师。',
  CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN: '这个包会改动数据库迁移、启动检查或数据库格式相关的文件，代码升级包不允许。不要继续，请找老师。',
  CORE_UPGRADE_RECOVERY_REQUIRED: '上次升级没有完成。请用同一个升级包运行 recover；不要手工删除任何文件。',
  CORE_UPGRADE_APPLY_ROLLED_BACK: '升级途中出错，已自动恢复到升级前。请记下这条信息，重新运行 plan，不要立刻再 apply。',
  CORE_UPGRADE_ROLLBACK_FAILED: '自动恢复无法确认成功。请停止所有 Commit、Push 和部署，保留现场，立即找老师。',
  CORE_UPGRADE_KIT_EXTRA_FILE: '升级包里有不该有的文件。不要使用这个包，请重新向 Owner 取得。',
  CORE_UPGRADE_RUNNER_MISMATCH: '升级包里的工具文件被改过。不要使用这个包，请重新向 Owner 取得。',
  CORE_UPGRADE_OPERATION_PLAN_MISMATCH: '升级包内容与你的系统对不上，原因不明。没有改任何文件，请找老师。',
  CORE_UPGRADE_CHECK_DEPENDENCIES_MISSING: '仓库根目录没有 node_modules 连结。请先按说明第 8 节在仓库外装好依赖并建立连结，再运行 check。',
  CORE_UPGRADE_CHECK_NOT_UPGRADED: '这个仓库不是用这个升级包升级后的版本，不能对照它的已知失败清单。请先完成 apply；做不到时请找老师。',
  CORE_UPGRADE_CHECK_SCRIPT_CHANGED: 'package.json 里 npm run check 的内容和官方不同。不要改它，请找老师。',
  CORE_UPGRADE_CHECK_LOGS_INVALID: '--logs 必须是仓库外、还不存在的新文件夹，而且它的上一层文件夹要已经存在。',
  CORE_UPGRADE_KNOWN_FAILURES_MISMATCH: '升级包里的已知失败清单被改过，或不属于这个版本。不要使用这个包，请重新向 Owner 取得。',
  CORE_UPGRADE_KNOWN_FAILURES_INVALID: '升级包里的已知失败清单格式不对。不要使用这个包，请重新向 Owner 取得。',
  CORE_UPGRADE_CHECK_ENVIRONMENT_MISMATCH: '你电脑的 Node 主版本或操作系统，和老师产生已知失败清单时不同，无法对照，所以没有运行检查。不准记成 PASS。请把这两行交给老师，换成相同环境再跑，或请老师提供你这个环境的升级包。',
  CORE_UPGRADE_CHECK_PREVIOUS_INVALID: '--previous-logs 必须是第一次 check 要求重跑时的那个 logs 文件夹（里面有 check-result.json），而且是同一个升级包、同一个仓库。只能重跑一次；第二次仍有新失败时请找老师。',
  CORE_UPGRADE_CHECK_RERUN_LOGS_INVALID: '重跑的 --logs 必须是第一次的 logs 文件夹名称后面加 -rerun（就是第一次结果里 rerunCommand 写的那个），不能用其他名字。请照 rerunCommand 原样执行。',
  CORE_UPGRADE_CHECK_RERUN_INPUT_CHANGED: '第一次检查之后，仓库里的程序或测试文件有改动，所以不能当成「原样重跑」。不准记成 PASS。请把两个 logs 文件夹交给老师，不要自己改文件后再跑。',
  CORE_UPGRADE_CHECK_RERUN_ENVIRONMENT_MISMATCH: '重跑时的 Node 主版本或操作系统和第一次不同，不能当成原样重跑。请用第一次的同一台电脑、同一个 Node 版本，或找老师。',
  CORE_UPGRADE_CHECK_PREVIOUS_ALREADY_USED: '这一份第一次检查的记录已经重跑过一次，只能重跑一次。不准记成 PASS；请把两个 logs 文件夹交给老师。',
  CORE_UPGRADE_CHECK_INPUT_UNREADABLE: '读不到仓库的文件清单（git ls-files 失败）。请确认在仓库根目录、git 可以使用，或找老师。',
  CORE_UPGRADE_CHECK_RECORD_UNPARSED: '（老师用）有失败读不出原因，不能写进已知失败清单。请看 unparsed 列出的项目和 logs，修好后重新运行 check-record。',
};

// Fixed facts that help the teacher, never test output: the two environments, or which ids were unreadable.
function errorDetails(error) {
  if (error?.listEnvironment) return `listEnvironment=${JSON.stringify(error.listEnvironment)}\nthisEnvironment=${JSON.stringify(error.thisEnvironment)}\n`;
  if (Array.isArray(error?.unparsed)) return error.unparsed.slice(0, 20).map(id => `unparsed=${id}\n`).join('');
  return '';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli().then(result => {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    // A rerun request or a new failure is not a pass, so the exit code must say so too.
    if (result?.status === 'NEW_FAILURES' || result?.status === 'RERUN_REQUIRED') process.exitCode = 1;
  }).catch(error => {
    const code = /^[A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'CORE_UPGRADE_FAILED';
    process.stderr.write(`${code}\n${Object.hasOwn(errorHelpZh, code) ? errorHelpZh[code] + '\n' : ''}${errorDetails(error)}`);
    process.exitCode = 1;
  });
}
