import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  applyCoreUpgrade,
  applyCoreUpgradeOperation,
  beginCoreUpgrade,
  checkUpgradedRepo,
  createCoreUpgradeKit,
  parseCheckFailures,
  planCoreUpgrade,
  recordKnownCheckFailures,
  recoverCoreUpgrade,
} from '../../tools/student-upgrade/core-upgrade-kit.mjs';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha256 = value => createHash('sha256').update(value).digest('hex');

function write(root, relative, value) {
  const target = path.join(root, ...relative.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, value);
}

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
}

function manifest(root) {
  const files = [];
  function visit(directory, prefix = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (relative === '.student-export-manifest.json' || relative.startsWith('data/')) continue;
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(target, relative);
      else if (entry.isFile()) files.push({ path: relative, sha256: sha256(fs.readFileSync(target)) });
      else throw new Error('TEST_SPECIAL_FILE');
    }
  }
  visit(root);
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const contentFingerprint = sha256(files.map(file => `${file.path}\0${file.sha256}\n`).join(''));
  const value = { schemaVersion: '1.0.0', exportId: 'STUDENT_AI_BUSINESS_SYSTEM_MASTER_TEMPLATE_V1_CLEAN_EXPORT',
    fileCount: files.length, contentFingerprint, files };
  fs.writeFileSync(path.join(root, '.student-export-manifest.json'), JSON.stringify(value, null, 2) + '\n');
  return value;
}

function fixture(customize) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nexrep-core-upgrade-'));
  const from = path.join(parent, 'from'), to = path.join(parent, 'to'), repo = path.join(parent, 'student-repo'), kit = path.join(parent, 'kit');
  fs.mkdirSync(from); fs.mkdirSync(to);
  for (const root of [from, to]) {
    write(root, 'core/student-update/upgrade-preflight.ts', fs.readFileSync(path.join(sourceRoot, 'core/student-update/upgrade-preflight.ts')));
    write(root, 'core/protected.txt', root === from ? 'protected-v1\n' : 'protected-v2\n');
    write(root, 'database/migrations/0001_base.sql', 'CREATE TABLE baseline(id TEXT PRIMARY KEY);\n');
    write(root, 'extensions/demo/extension.json', '{"id":"demo","version":1}\n');
    write(root, 'apps/dashboard/public/student/custom.js', 'export const student = true;\n');
    write(root, 'README.md', root === from ? '# Version 1\n' : '# Version 2\n');
  }
  write(to, 'core/new-core-file.txt', 'new protected core file\n');
  write(to, '.gitattributes', '* -text\n');
  customize?.({ from, to });
  const fromManifest = manifest(from), toManifest = manifest(to);
  fs.cpSync(from, repo, { recursive: true });
  return { parent, from, to, repo, kit, fromManifest, toManifest };
}

async function preparedFixture(customize) {
  const value = fixture(customize);
  const created = await createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit,
    fromLabel: 'build-fix-e078361', toLabel: 'upgrade-kit-mvp' });
  return { ...value, created };
}

test('code-only kit applies official core while preserving extensions, student frontend and data', async () => {
  const value = await preparedFixture();
  try {
    write(value.repo, 'extensions/demo/extension.json', '{"id":"demo","studentChange":true}\n');
    write(value.repo, 'apps/dashboard/public/student/custom.js', 'export const student = "changed";\n');
    write(value.repo, 'data/business.db', 'synthetic-business-data\n');
    const plan = await planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit });
    assert.equal(plan.status, 'READY');
    assert.equal(plan.schemaMigrations, 'FORBIDDEN');
    assert.equal(plan.dataPathsTouched, false);
    const result = await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    assert.equal(result.status, 'APPLIED');
    assert.equal(fs.readFileSync(path.join(value.repo, 'core/protected.txt'), 'utf8'), 'protected-v2\n');
    assert.equal(fs.readFileSync(path.join(value.repo, 'core/new-core-file.txt'), 'utf8'), 'new protected core file\n');
    assert.match(fs.readFileSync(path.join(value.repo, 'extensions/demo/extension.json'), 'utf8'), /studentChange/);
    assert.match(fs.readFileSync(path.join(value.repo, 'apps/dashboard/public/student/custom.js'), 'utf8'), /changed/);
    assert.equal(fs.readFileSync(path.join(value.repo, 'data/business.db'), 'utf8'), 'synthetic-business-data\n');
    assert.equal(JSON.parse(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'))).contentFingerprint,
      value.toManifest.contentFingerprint);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('protected local core modification blocks before any write and lists the conflict', async () => {
  const value = await preparedFixture();
  try {
    write(value.repo, 'core/protected.txt', 'student changed protected core\n');
    const before = fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'));
    const plan = await planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit });
    assert.equal(plan.status, 'BLOCKED');
    assert.equal(plan.blockers.includes('CONFLICT:core/protected.txt'), true);
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 }), /CORE_UPGRADE_BLOCKED/);
    assert.deepEqual(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json')), before);
    assert.equal(fs.existsSync(path.join(value.repo, 'core/new-core-file.txt')), false);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('interrupted transaction is recoverable with no half-applied source', async () => {
  const value = await preparedFixture();
  try {
    const beforeManifest = fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'));
    await beginCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    applyCoreUpgradeOperation(value.repo, 0);
    assert.equal(fs.existsSync(path.join(value.repo, '.student-core-upgrade-journal.json')), true);
    const recovered = recoverCoreUpgrade(value.repo);
    assert.equal(recovered.status, 'ROLLED_BACK');
    assert.equal(fs.readFileSync(path.join(value.repo, 'core/protected.txt'), 'utf8'), 'protected-v1\n');
    assert.equal(fs.existsSync(path.join(value.repo, 'core/new-core-file.txt')), false);
    assert.deepEqual(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json')), beforeManifest);
    assert.equal(fs.existsSync(path.join(value.repo, '.student-core-upgrade-journal.json')), false);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('apply refuses an earlier interrupted transaction without touching it; only recover restores', async () => {
  const value = await preparedFixture();
  try {
    await beginCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    applyCoreUpgradeOperation(value.repo, 0);
    const journalPath = path.join(value.repo, '.student-core-upgrade-journal.json');
    const journalBefore = fs.readFileSync(journalPath);
    const halfApplied = fs.readFileSync(path.join(value.repo, 'README.md'), 'utf8');
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 }), /CORE_UPGRADE_RECOVERY_REQUIRED/);
    assert.deepEqual(fs.readFileSync(journalPath), journalBefore);
    assert.equal(fs.readFileSync(path.join(value.repo, 'README.md'), 'utf8'), halfApplied);
    assert.equal(recoverCoreUpgrade(value.repo).status, 'ROLLED_BACK');
    assert.equal(fs.readFileSync(path.join(value.repo, 'core/protected.txt'), 'utf8'), 'protected-v1\n');
    assert.equal(fs.existsSync(journalPath), false);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('apply failure rolls back automatically and retains the original release', async () => {
  const value = await preparedFixture();
  try {
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256,
      checkpoint: ({ index }) => { if (index === 0) throw new Error('SYNTHETIC_INTERRUPTION'); },
    }), /CORE_UPGRADE_APPLY_ROLLED_BACK/);
    assert.equal(fs.readFileSync(path.join(value.repo, 'core/protected.txt'), 'utf8'), 'protected-v1\n');
    assert.equal(fs.existsSync(path.join(value.repo, 'core/new-core-file.txt')), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'))).contentFingerprint,
      value.fromManifest.contentFingerprint);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('schema migration changes are forbidden in the MVP kit', async () => {
  const value = fixture();
  try {
    write(value.to, 'database/migrations/0002_not_allowed.sql', 'ALTER TABLE baseline ADD COLUMN blocked TEXT;\n');
    manifest(value.to);
    await assert.rejects(() => createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit }),
      /CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN/);
    assert.equal(fs.existsSync(value.kit), false);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('real migration file names (.up.sql and .down.sql) are forbidden when a kit is created', async () => {
  for (const name of ['0002_new_table.up.sql', '0002_new_table.down.sql', '0002_NEW_TABLE.UP.SQL']) {
    const value = fixture(({ to }) => write(to, `database/migrations/${name}`, 'CREATE TABLE added(id TEXT);\n'));
    try {
      await assert.rejects(() => createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit }),
        /CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN/, name);
      assert.equal(fs.existsSync(value.kit), false);
    } finally {
      fs.rmSync(value.parent, { recursive: true, force: true });
    }
  }
});

// Builds a kit by hand, skipping create's checks, to prove plan/apply refuse it on their own.
// `omit` leaves chosen changes out of the operations, so only the target manifest carries them.
function handBuiltKit(value, { omit = () => false } = {}) {
  const base = new Map(value.fromManifest.files.map(file => [file.path, file.sha256]));
  const operations = value.toManifest.files
    .filter(file => !/^extensions\/|^apps\/dashboard\/public\/student\//.test(file.path) && base.get(file.path) !== file.sha256)
    .filter(file => !omit(file.path))
    .map(file => {
      const bytes = fs.readFileSync(path.join(value.to, ...file.path.split('/')));
      write(value.kit, `payload/${file.path}`, bytes);
      return { action: base.has(file.path) ? 'REPLACE' : 'ADD', path: file.path, fromSha256: base.get(file.path) ?? null,
        toSha256: file.sha256, bytes: bytes.length };
    })
    .sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const runner = fs.readFileSync(path.join(sourceRoot, 'tools/student-upgrade/core-upgrade-kit.mjs'));
  const targetRaw = fs.readFileSync(path.join(value.to, '.student-export-manifest.json'));
  const fromRaw = fs.readFileSync(path.join(value.from, '.student-export-manifest.json'));
  write(value.kit, 'core-upgrade-kit.mjs', runner);
  write(value.kit, 'target-student-export-manifest.json', targetRaw);
  const kit = { schemaVersion: '1.0.0', kitId: 'core-hand-built-test', mode: 'CODE_ONLY_NO_SCHEMA_MIGRATION',
    contractVersion: 'student-cloud-core-upgrade-v1', ownerApprovalRequired: true, publisherSignatureVerified: false,
    runnerSha256: sha256(runner),
    from: { contentFingerprint: value.fromManifest.contentFingerprint, manifestSha256: sha256(fromRaw) },
    to: { contentFingerprint: value.toManifest.contentFingerprint, manifestSha256: sha256(targetRaw) },
    payloadFingerprint: sha256(operations.map(item => `${item.action}\0${item.path}\0${item.fromSha256 ?? ''}\0${item.toSha256}\0${item.bytes}\n`).join('')),
    operations, knownCheckFailures: null };
  const kitRaw = JSON.stringify(kit, null, 2) + '\n';
  write(value.kit, 'core-upgrade-kit.json', kitRaw);
  return sha256(kitRaw);
}

test('a hand-built kit that adds a real-named migration is refused at plan and apply', async () => {
  const value = fixture(({ to }) => write(to, 'database/migrations/0002_new_table.up.sql', 'CREATE TABLE added(id TEXT);\n'));
  try {
    const kitSha = handBuiltKit(value);
    const before = fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'));
    await assert.rejects(() => planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit }), /CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN/);
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: kitSha }),
      /CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN/);
    assert.deepEqual(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json')), before);
    assert.equal(fs.existsSync(path.join(value.repo, 'database/migrations/0002_new_table.up.sql')), false);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('any file under database/migrations is forbidden at create, whatever its extension', async () => {
  for (const name of ['0002_new_table.ddl', '0002_notes.txt', '0002_no_extension', 'README.md', 'nested/0002.json']) {
    const value = fixture(({ to }) => write(to, `database/migrations/${name}`, 'CREATE TABLE added(id TEXT);\n'));
    try {
      await assert.rejects(() => createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit }),
        /CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN/, name);
      assert.equal(fs.existsSync(value.kit), false);
    } finally {
      fs.rmSync(value.parent, { recursive: true, force: true });
    }
  }
});

// A .ddl file the official loader ignores, plus a loader changed to read it.
const ddlLoader = '\nexport const extraSchemaSuffix = ".ddl";\n';
const withLoader = ({ from, to }) => {
  write(from, 'database/dev/migration-runner.ts', 'export const suffix = ".up.sql";\n');
  write(to, 'database/dev/migration-runner.ts', `export const suffix = ".up.sql";${ddlLoader}`);
};

test('.ddl migration plus a modified loader is refused at create, plan and apply with no writes', async () => {
  const value = fixture(({ from, to }) => {
    withLoader({ from, to });
    write(to, 'database/migrations/0035_landing_intake.ddl', 'CREATE TABLE landing_intake(id TEXT);\n');
  });
  try {
    await assert.rejects(() => createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit }),
      /CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN/);
    assert.equal(fs.existsSync(value.kit), false);
    const kitSha = handBuiltKit(value);
    const before = fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'));
    await assert.rejects(() => planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit }), /CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN/);
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: kitSha }),
      /CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN/);
    assert.deepEqual(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json')), before);
    assert.equal(fs.existsSync(path.join(value.repo, 'database/migrations/0035_landing_intake.ddl')), false);
    assert.doesNotMatch(fs.readFileSync(path.join(value.repo, 'database/dev/migration-runner.ts'), 'utf8'), /\.ddl/);
    assert.equal(fs.existsSync(path.join(value.repo, '.student-core-upgrade-journal.json')), false);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('a modified loader alone (schema file kept outside migrations) is refused at create, plan and apply', async () => {
  const value = fixture(({ from, to }) => {
    withLoader({ from, to });
    write(to, 'integrations/landing/0035_landing_intake.ddl', 'CREATE TABLE landing_intake(id TEXT);\n');
  });
  try {
    await assert.rejects(() => createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit }),
      /CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN/);
    assert.equal(fs.existsSync(value.kit), false);
    // The loader is listed in the operations: the kit itself is refused.
    const kitSha = handBuiltKit(value);
    const before = fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'));
    await assert.rejects(() => planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit }), /CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN/);
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: kitSha }),
      /CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN/);
    assert.deepEqual(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json')), before);
    assert.doesNotMatch(fs.readFileSync(path.join(value.repo, 'database/dev/migration-runner.ts'), 'utf8'), /\.ddl/);
    assert.equal(fs.existsSync(path.join(value.repo, 'integrations/landing/0035_landing_intake.ddl')), false);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('schema-layer change carried only by the target manifest is still refused at plan and apply', async () => {
  const value = fixture(withLoader);
  try {
    const kitSha = handBuiltKit(value, { omit: relative => relative === 'database/dev/migration-runner.ts' });
    const before = fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'));
    await assert.rejects(() => planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit }), /CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN/);
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: kitSha }),
      /CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN/);
    assert.deepEqual(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json')), before);
    assert.equal(fs.readFileSync(path.join(value.repo, 'core/protected.txt'), 'utf8'), 'protected-v1\n');
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('every schema-layer rule refuses a changed file at create', async () => {
  const changed = [
    'database/migrate.ts', 'database/migration-checksum.ts', 'database/dev/pglite-database.ts', 'database/seed/0001_agent_registry.sql',
    'database/whatsapp-reply-policy/0001_reply_policy.up.sql', 'deploy/railway/classroom/booking-schema.sql',
    'deploy/railway/classroom/baseline.ts', 'core/student-update/cloud-startup-schema.ts', 'core/student-update/upgrade-preflight.ts',
    'core/student-update/cloud-clean-restart.ts', 'core/student-update/verified-sql-upgrade.ts', 'deploy/railway/storage.ts',
    'deploy/railway/start.mjs', 'deploy/railway/config.mjs', 'apps/dashboard/production-server.ts',
    'apps/dashboard/student-cloud-joint-entry.ts', 'tools/cloud-build/source-build.mjs', 'Dockerfile', 'railway.json',
    'package.json', 'package-lock.json', 'integrations/any/new-schema.PGSQL',
  ];
  for (const relative of changed) {
    const value = fixture(({ from, to }) => {
      if (relative !== 'core/student-update/upgrade-preflight.ts') write(from, relative, 'official-v1\n');
      write(to, relative, relative === 'core/student-update/upgrade-preflight.ts'
        ? fs.readFileSync(path.join(sourceRoot, relative), 'utf8') + '\n// changed\n' : 'official-v2\n');
    });
    try {
      await assert.rejects(() => createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit }),
        /CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN/, relative);
      assert.equal(fs.existsSync(value.kit), false, relative);
    } finally {
      fs.rmSync(value.parent, { recursive: true, force: true });
    }
  }
});

test('ordinary query code under database/repositories still upgrades', async () => {
  const value = await preparedFixture(({ from, to }) => {
    write(from, 'database/repositories/workflow-store.ts', 'export const store = 1;\n');
    write(to, 'database/repositories/workflow-store.ts', 'export const store = 2;\n');
  });
  try {
    const plan = await planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit });
    assert.equal(plan.status, 'READY');
    assert.ok(plan.operations.some(item => item.path === 'database/repositories/workflow-store.ts'));
    const result = await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    assert.equal(result.status, 'APPLIED');
    assert.equal(fs.readFileSync(path.join(value.repo, 'database/repositories/workflow-store.ts'), 'utf8'), 'export const store = 2;\n');
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

const officialAppJs = ({ from, to }) => {
  write(from, 'apps/dashboard/public/app.js', 'export const app = "official-v1";\n');
  write(to, 'apps/dashboard/public/app.js', 'export const app = "official-v2-conversation-lock";\n');
};

test('student-modified app.js is a readable BLOCKED, not a hard plan mismatch, and nothing is written', async () => {
  const value = await preparedFixture(officialAppJs);
  try {
    assert.equal(value.created.operations > 0, true);
    write(value.repo, 'apps/dashboard/public/app.js', 'export const app = "official-v1"; // student widget\n');
    const before = fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'));
    const plan = await planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit });
    assert.equal(plan.status, 'BLOCKED');
    assert.deepEqual(plan.blockers, ['STUDENT_FRONTEND_MODIFIED:apps/dashboard/public/app.js']);
    assert.equal(plan.blockerDetails[0].code, 'STUDENT_FRONTEND_MODIFIED');
    assert.equal(plan.blockerDetails[0].path, 'apps/dashboard/public/app.js');
    // Only extensions/<id>/ deploys; new files under public/student/ fail the Railway build.
    assert.match(plan.blockerDetails[0].explanationZh, /extensions\/<扩展ID>\/（网址是 \/extensions\/<扩展ID>\//);
    assert.doesNotMatch(plan.blockerDetails[0].explanationZh, /public\/student/);
    assert.match(plan.summaryZh, /没有改任何文件/);
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 }), /CORE_UPGRADE_BLOCKED/);
    assert.deepEqual(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json')), before);
    assert.match(fs.readFileSync(path.join(value.repo, 'apps/dashboard/public/app.js'), 'utf8'), /student widget/);
    assert.equal(fs.existsSync(path.join(value.repo, 'core/new-core-file.txt')), false);
    assert.equal(fs.readdirSync(value.parent).some(name => name.startsWith('.nexrep-core-upgrade-')), false);

    // The documented next step: move the change into student/ and restore the official app.js.
    write(value.repo, 'apps/dashboard/public/student/widget.js', 'export const widget = true;\n');
    fs.copyFileSync(path.join(value.from, 'apps/dashboard/public/app.js'), path.join(value.repo, 'apps/dashboard/public/app.js'));
    const replanned = await planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit });
    assert.equal(replanned.status, 'READY');
    const result = await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    assert.equal(result.status, 'APPLIED');
    assert.match(fs.readFileSync(path.join(value.repo, 'apps/dashboard/public/app.js'), 'utf8'), /conversation-lock/);
    assert.match(fs.readFileSync(path.join(value.repo, 'apps/dashboard/public/student/widget.js'), 'utf8'), /widget/);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('student-modified app.js stays READY and preserved when the kit does not replace app.js', async () => {
  const value = await preparedFixture(({ from, to }) => {
    for (const root of [from, to]) write(root, 'apps/dashboard/public/app.js', 'export const app = "official-v1";\n');
  });
  try {
    write(value.repo, 'apps/dashboard/public/app.js', 'export const app = "official-v1"; // student widget\n');
    const plan = await planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit });
    assert.equal(plan.status, 'READY');
    assert.deepEqual(plan.blockerDetails, []);
    await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    assert.match(fs.readFileSync(path.join(value.repo, 'apps/dashboard/public/app.js'), 'utf8'), /student widget/);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('a protected file already equal to the new version is BLOCKED with guidance, not a hard mismatch', async () => {
  const value = await preparedFixture();
  try {
    fs.copyFileSync(path.join(value.to, 'core/protected.txt'), path.join(value.repo, 'core/protected.txt'));
    const plan = await planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit });
    assert.equal(plan.status, 'BLOCKED');
    assert.deepEqual(plan.blockers, ['LOCAL_ALREADY_TARGET:core/protected.txt']);
    assert.match(plan.blockerDetails[0].explanationZh, /Git commit/);
    await assert.rejects(() => applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 }), /CORE_UPGRADE_BLOCKED/);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('kit rejects an unmanifested extra file before planning or writes', async () => {
  const value = await preparedFixture();
  try {
    write(value.kit, 'unexpected-script.mjs', 'throw new Error("must not run");\n');
    await assert.rejects(() => planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit }), /CORE_UPGRADE_KIT_EXTRA_FILE/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json'))).contentFingerprint,
      value.fromManifest.contentFingerprint);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('Windows autocrlf cannot rewrite bytes after the kit installs gitattributes', async () => {
  const value = await preparedFixture();
  try {
    git(value.repo, 'init');
    git(value.repo, 'config', 'user.name', 'Synthetic Student');
    git(value.repo, 'config', 'user.email', 'synthetic@example.invalid');
    git(value.repo, 'config', 'core.autocrlf', 'false');
    git(value.repo, 'add', '--all');
    git(value.repo, 'commit', '-m', 'synthetic build-fix baseline');

    const result = await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit,
      approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    assert.equal(result.status, 'APPLIED');
    assert.equal(fs.readFileSync(path.join(value.repo, '.gitattributes'), 'utf8'), '* -text\n');

    git(value.repo, 'config', 'core.autocrlf', 'true');
    git(value.repo, 'add', '--all');
    const targetManifest = JSON.parse(fs.readFileSync(path.join(value.repo, '.student-export-manifest.json')));
    for (const entry of targetManifest.files) {
      const staged = execFileSync('git', ['show', `:${entry.path}`], { cwd: value.repo, windowsHide: true });
      assert.equal(sha256(staged), entry.sha256, entry.path);
    }
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

// ---- npm run check against the kit's known-failure list ----
const checkScriptValue = 'npm run typecheck && npm test && npm run test:cloud-build && npm run test:student-core-upgrade';
const allSteps = ['typecheck', 'test', 'test:cloud-build', 'test:student-core-upgrade'];

// Node 24 spec reporter output; `shift` changes line numbers and timings like another machine would.
// `error` is the error block printed under each failure (its root cause).
function specFailures(names, file, shift = 0, error = null) {
  return `ℹ tests 9\nℹ fail ${names.length}\n\n✖ failing tests:\n\n` + names.map((name, index) =>
    `test at ${file}:${10 + index + shift}:${1 + shift}\n✖ ${name} (${(index + 1) * 3.25 + shift}ms)\n` +
    (error ?? `  Error: boom\n      at TestContext.<anonymous> (${file}:${12 + index + shift}:${5 + shift})\n      at async Test.run (node:internal/test_runner/test:${1389 + shift}:7)\n`)).join('\n');
}
const withoutCause = ids => ids.map(id => id.replace(/\|cause:[0-9a-f]{16}$/, ''));
const causeOf = id => /\|cause:([0-9a-f]{16})$/.exec(id)?.[1];

function fakeSteps(table) {
  const calls = [];
  return { calls, runStep: (root, step) => { calls.push(step); return table[step] ?? { exitCode: 0, output: 'ok\n' }; } };
}

const withCheckScript = ({ from, to }) => {
  for (const root of [from, to]) write(root, 'package.json', JSON.stringify({ name: 'fixture', scripts: { check: checkScriptValue } }, null, 2) + '\n');
};

function cleanRelease(value, name = 'clean-release', source = value.to) {
  const root = path.join(value.parent, name);
  fs.cpSync(source, root, { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules'));
  return root;
}

test('check failure ids ignore machine path, line numbers and timings, and carry the root cause', () => {
  const teacher = specFailures(['Sales sanitizes 401', 'Phase 04 down migration'], 'D:\\clean\\v232\\tests\\x.test.ts');
  const student = specFailures(['Sales sanitizes 401', 'Phase 04 down migration'], 'file:///C:/Users/Student/repo/tests/x.test.ts', 7);
  const a = parseCheckFailures('test', teacher, 1, 'D:\\clean\\v232');
  const b = parseCheckFailures('test', student, 1, 'C:\\Users\\Student\\repo');
  assert.deepEqual(withoutCause(a), ['test|tests/x.test.ts|Phase 04 down migration', 'test|tests/x.test.ts|Sales sanitizes 401']);
  assert.ok(a.every(id => /\|cause:[0-9a-f]{16}$/.test(id)));
  assert.deepEqual(b, a);
  // Only the final "failing tests" summary counts; progress lines and parent tests are not extra failures.
  assert.deepEqual(withoutCause(parseCheckFailures('test', `▶ parent\n  ✖ child (1ms)\n✖ parent (2ms)\n${specFailures(['child'], 'tests/p.test.ts')}`, 1, '.')),
    ['test|tests/p.test.ts|child']);
  assert.deepEqual(parseCheckFailures('typecheck', 'apps/a.ts(3,9): error TS2322: Type x.\r\napps/b.ts:4:1 - error TS2304: Cannot find name y.\n', 2, '.'),
    ['typecheck|apps/a.ts|TS2322: Type x.', 'typecheck|apps/b.ts|TS2304: Cannot find name y.']);
  assert.deepEqual(parseCheckFailures('test:cloud-build', 'Segmentation fault\n', 139, '.'), ['test:cloud-build|EXIT_NONZERO_NO_PARSED_FAILURE']);
  assert.deepEqual(parseCheckFailures('test', 'ℹ fail 0\n', 0, '.'), []);
});

test('the same test failing for another reason is a different failure', () => {
  const run = error => parseCheckFailures('test', specFailures(['Verify stays fail-closed'], 'tests/v.test.ts', 0, error), 1, '.')[0];
  const at = '      at TestContext.<anonymous> (tests/v.test.ts:83:12)\n';
  const forbidden = run(`  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  \n  403 !== 201\n  \n${at}`);
  const crashed = run(`  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  \n  500 !== 201\n  \n${at}`);
  const typeError = run(`  TypeError: Cannot read properties of undefined (reading 'id')\n${at}`);
  const elsewhere = run(`  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  \n  403 !== 201\n  \n      at importReviewActivate (tests/helpers/brain.ts:67:10)\n`);
  assert.equal(withoutCause([forbidden, crashed, typeError, elsewhere]).every(id => id === 'test|tests/v.test.ts|Verify stays fail-closed'), true);
  assert.equal(new Set([forbidden, crashed, typeError, elsewhere].map(causeOf)).size, 4, 'status code, error type and failing frame all count');
  // What does not change the cause: ids, hashes, timings, line numbers, a temp folder's random name,
  // this machine's repo path, and the assertion's property dump.
  const teacherRoot = path.resolve(os.tmpdir(), 'teacher clean'), studentRoot = path.resolve(os.homedir(), 'student repo');
  const errorFor = (root, shift) => `  AssertionError [ERR_ASSERTION]: {"code":"STUDENT_LICENSE_REQUIRED","requestId":"${shift ? 'de50e092-b60d-4f5b-9d89-fe05da3178a6' : '6bfb79a2-5b3c-41b7-93e6-038a1c6eb051'}"} took ${shift + 12}ms in ${path.join(os.tmpdir(), `fixture ${shift ? 'Yh0j66' : 'TgbKyF'}`, 'START.mjs')} sha ${shift ? 'a'.repeat(64) : 'b'.repeat(64)}\n` +
    `  \n  false !== true\n  \n      at Object.request (${path.join(root, 'tests', 'v.test.ts')}:${40 + shift}:${220 + shift})\n      at process.processTicksAndRejections (node:internal/process/task_queues:104:5) {\n    generatedMessage: false,\n    code: 'ERR_ASSERTION',\n    actual: ${shift},\n  }\n`;
  const onTeacher = parseCheckFailures('test', specFailures(['Verify stays fail-closed'], path.join(teacherRoot, 'tests', 'v.test.ts'), 0, errorFor(teacherRoot, 0)), 1, teacherRoot);
  const onStudent = parseCheckFailures('test', specFailures(['Verify stays fail-closed'], path.join(studentRoot, 'tests', 'v.test.ts'), 5, errorFor(studentRoot, 5)), 1, studentRoot);
  assert.deepEqual(onStudent, onTeacher);
});

test('the inner [cause] chain is part of the cause: same outer error, different inner error is a different failure', () => {
  const run = error => parseCheckFailures('test', specFailures(['provider call works'], 'tests/net.test.ts', 0, error), 1, '.')[0];
  // Node 24 output for an error with a cause; `shift` changes ports, errno, line numbers like another run would.
  const fetchFailed = (inner, shift = 0) => `  TypeError: fetch failed\n      at node:internal/deps/undici/undici:${15422 + shift}:13\n` +
    `      at async TestContext.<anonymous> (tests/net.test.ts:${9 + shift}:5) {\n${inner(shift)}  }\n`;
  const refused = shift => `    [cause]: Error: connect ECONNREFUSED 127.0.0.1:${54321 + shift}\n` +
    `        at TCPConnectWrap.afterConnect [as oncomplete] (node:net:${1637 + shift}:16) {\n      errno: ${-4078 - shift},\n      code: 'ECONNREFUSED',\n` +
    `      syscall: 'connect',\n      address: '127.0.0.1',\n      port: ${54321 + shift}\n    }\n`;
  const expired = shift => `    [cause]: Error: certificate has expired\n        at TLSSocket.onConnectSecure (node:_tls_wrap:${1679 + shift}:34) {\n      code: 'CERT_HAS_EXPIRED'\n    }\n`;
  const sameMessageOtherCode = shift => `    [cause]: Error: connect ECONNREFUSED 127.0.0.1:${54321 + shift}\n        at x (node:net:1:1) {\n      code: 'ECONNRESET'\n    }\n`;
  const nested = innerMost => shift => `    [cause]: Error: provider unreachable\n        at callProvider (node:internal/x:${1 + shift}:1) {\n` +
    `      [cause]: Error: ${innerMost}\n          at y (node:net:${2 + shift}:2) {\n        code: 'E${innerMost.toUpperCase().replace(/\W/g, '')}'\n      }\n    }\n`;
  const aggregate = codes => shift => `    [cause]: AggregateError [ERR_ALL_FAILED]: all addresses failed\n        at z (node:net:${3 + shift}:3) {\n      [errors]: [\n` +
    codes.map(item => `        Error: connect ${item} ::1:${3000}\n            at q (node:net:${4 + shift}:4) {\n          code: '${item}'\n        }`).join(',\n') + `\n      ]\n    }\n`;

  const a = run(fetchFailed(refused)), b = run(fetchFailed(expired));
  assert.equal(withoutCause([a])[0], withoutCause([b])[0], 'same test, same outer error');
  assert.notEqual(causeOf(a), causeOf(b), 'ECONNREFUSED and an expired certificate are different failures');
  assert.notEqual(causeOf(run(fetchFailed(sameMessageOtherCode))), causeOf(a), 'the inner code counts, not only its message');
  assert.notEqual(causeOf(run(fetchFailed(nested('timeout')))), causeOf(run(fetchFailed(nested('refused')))), 'a cause of a cause counts');
  assert.notEqual(causeOf(run(fetchFailed(aggregate(['ECONNREFUSED', 'ETIMEDOUT'])))), causeOf(run(fetchFailed(aggregate(['ECONNREFUSED', 'EHOSTUNREACH'])))),
    'each error inside an AggregateError counts');
  // The same cause chain on another run (ephemeral port, errno, Node line numbers) is the same failure.
  assert.equal(run(fetchFailed(refused, 7)), a);
  assert.equal(run(fetchFailed(nested('timeout'), 3)), run(fetchFailed(nested('timeout'))));
  assert.equal(run(fetchFailed(aggregate(['ECONNREFUSED', 'ETIMEDOUT']), 5)), run(fetchFailed(aggregate(['ECONNREFUSED', 'ETIMEDOUT']))));
  // The outer error's own `code:` property counts too (a database error without a [CODE] in its header).
  const pg = code => `  error: relation "x" does not exist\n      at query (node_modules/pg/lib/client.js:1:1) {\n    length: 104,\n    severity: 'ERROR',\n    code: '${code}'\n  }\n`;
  assert.notEqual(causeOf(run(pg('42P01'))), causeOf(run(pg('42703'))));
});

test('a whole file that fails is matched by the error printed before its ✖ line; no readable cause is cause:NONE', () => {
  // Teacher and student repos at different places; the summary names the file with \ or /.
  const crash = (file, root, code, shift = 0) => {
    const url = `${pathToFileURL(root).href}/tests/cloud-build/e2e.test.mjs`;
    return `✔ another test (3ms)\n${url}:${10 + shift}\nif (!root) throw new Error('${code}');\n                             ^\n\nError: ${code}\n` +
      `    at ${url}:${10 + shift}:30\n    at ModuleJob.run (node:internal/modules/esm/module_job:439:25)\n\nNode.js v24.19.0\n✖ ${file} (${472.9 + shift}ms)\nℹ tests 2\n\n` +
      `✖ failing tests:\n\ntest at ${file}:1:1\n✖ ${file} (${472.9 + shift}ms)\n  'test failed'\n`;
  };
  const teacherRoot = path.join(os.tmpdir(), 'clean v232'), studentRoot = path.join(os.homedir(), 'student repo');
  const teacher = parseCheckFailures('test:cloud-build', crash('tests\\cloud-build\\e2e.test.mjs', teacherRoot, 'REGISTERED_CLOUD_E2E_TEST_REQUIRED'), 1, teacherRoot);
  const student = parseCheckFailures('test:cloud-build', crash('tests/cloud-build/e2e.test.mjs', studentRoot, 'REGISTERED_CLOUD_E2E_TEST_REQUIRED', 4), 1, studentRoot);
  assert.deepEqual(withoutCause(teacher), ['test:cloud-build|tests/cloud-build/e2e.test.mjs|tests/cloud-build/e2e.test.mjs']);
  assert.match(teacher[0], /\|cause:[0-9a-f]{16}$/);
  assert.deepEqual(student, teacher);
  const other = parseCheckFailures('test:cloud-build', crash('tests/cloud-build/e2e.test.mjs', studentRoot, 'SOMETHING_ELSE'), 1, studentRoot);
  assert.notEqual(causeOf(other[0]), causeOf(teacher[0]));
  // Nothing to read: neither under the summary entry nor before its ✖ line.
  const bare = file => `✖ failing tests:\n\ntest at ${file}:1:1\n✖ ${file} (20ms)\n  'test failed'\n`;
  assert.deepEqual(parseCheckFailures('test:cloud-build', bare('tests/cloud-build/e2e.test.mjs'), 1, '.'),
    ['test:cloud-build|tests/cloud-build/e2e.test.mjs|tests/cloud-build/e2e.test.mjs|cause:NONE']);
  assert.deepEqual(parseCheckFailures('test', '✖ failing tests:\n\ntest at tests/x.test.ts:3:1\n✖ no error lines (1ms)\n', 1, '.'),
    ['test|tests/x.test.ts|no error lines|cause:NONE']);
});

test('known-failure list: record on the clean release, ship it in the kit, compare after apply', async () => {
  const value = fixture(withCheckScript);
  try {
    const clean = cleanRelease(value);
    const teacher = fakeSteps({ test: { exitCode: 1, output: specFailures(['known A', 'known B'], path.join(clean, 'tests', 'x.test.ts')) } });
    const listPath = path.join(value.parent, 'known.json');
    const recorded = await recordKnownCheckFailures({ repoRoot: clean, outputPath: listPath, logsRoot: path.join(value.parent, 'logs-record'),
      runStep: teacher.runStep });
    assert.equal(recorded.status, 'RECORDED');
    assert.equal(recorded.failures, 2);
    assert.deepEqual(teacher.calls, allSteps);
    const created = await createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit, knownFailuresPath: listPath });
    assert.deepEqual(created.knownCheckFailures, { sha256: recorded.sha256, count: 2 });
    assert.deepEqual(fs.readFileSync(path.join(value.kit, 'known-check-failures.json')), fs.readFileSync(listPath));
    const recordedList = JSON.parse(fs.readFileSync(listPath, 'utf8'));
    const listEnvironment = { node: process.version, platform: process.platform };
    assert.deepEqual(recordedList.environment, listEnvironment);
    assert.equal(recordedList.schemaVersion, '2.0.0');
    assert.ok(recordedList.failures.every(id => /\|cause:[0-9a-f]{16}$/.test(id)));

    fs.mkdirSync(path.join(value.repo, 'node_modules'));
    let logIndex = 0;
    const logs = () => path.join(value.parent, `logs-${logIndex++}`);
    await assert.rejects(() => checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: logs(), runStep: fakeSteps({}).runStep }),
      /CORE_UPGRADE_CHECK_NOT_UPGRADED/);
    assert.equal((await planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit })).status, 'READY');
    await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: created.kitManifestSHA256 });

    const studentRun = names => fakeSteps({ test: names.length
      ? { exitCode: 1, output: specFailures(names, path.join(value.repo, 'tests', 'x.test.ts'), 3) } : { exitCode: 0, output: 'ok\n' } });
    const subsetRun = studentRun(['known A']), subsetLogs = logs();
    const subset = await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: subsetLogs, runStep: subsetRun.runStep });
    assert.equal(subset.status, 'PASS_WITH_KNOWN_FAILURES');
    assert.deepEqual(subset.newFailures, []);
    assert.deepEqual(withoutCause(subset.knownFailuresNotSeen), ['test|tests/x.test.ts|known B']);
    assert.deepEqual(subsetRun.calls, allSteps);
    assert.match(fs.readFileSync(path.join(subsetLogs, 'test.log'), 'utf8'), /known A/);

    const extra = await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: logs(),
      runStep: studentRun(['known A', 'brand new']).runStep });
    assert.equal(extra.status, 'RERUN_REQUIRED', 'a first run with new failures asks for one rerun');
    assert.deepEqual(withoutCause(extra.newFailures), ['test|tests/x.test.ts|brand new']);
    assert.match(extra.summaryZh, /不准记成 PASS/);

    // Same test name as a known failure, but failing for another reason: new.
    const otherCause = await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: logs(), runStep: fakeSteps({ test: { exitCode: 1,
      output: specFailures(['known A'], path.join(value.repo, 'tests', 'x.test.ts'), 3, '  TypeError: Cannot read properties of undefined\n') } }).runStep });
    assert.equal(otherCause.status, 'RERUN_REQUIRED', 'a first run with new failures asks for one rerun');
    assert.deepEqual(withoutCause(otherCause.newFailures), ['test|tests/x.test.ts|known A']);
    assert.notEqual(otherCause.newFailures[0], recordedList.failures.find(id => id.includes('|known A|')));
    // Same name, no readable cause: new, and the summary says why.
    const noCause = await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: logs(), runStep: fakeSteps({ test: { exitCode: 1,
      output: '✖ failing tests:\n\ntest at tests/x.test.ts:3:1\n✖ known A (1ms)\n' } }).runStep });
    assert.equal(noCause.status, 'RERUN_REQUIRED', 'a first run with new failures asks for one rerun');
    assert.deepEqual(noCause.newFailures, ['test|tests/x.test.ts|known A|cause:NONE']);
    assert.equal(noCause.unreadableFailures, 1);
    assert.match(noCause.summaryZh, /读不出失败原因，一律算新失败/);

    // Another Node major version or OS than the list: stop before running anything.
    const major = Number(process.version.slice(1).split('.')[0]);
    const otherPlatform = process.platform === 'win32' ? 'darwin' : 'win32';
    for (const environment of [{ node: `v${major - 2}.11.0`, platform: process.platform }, { node: process.version, platform: otherPlatform }]) {
      const run = fakeSteps({}), logsRoot = logs();
      await assert.rejects(() => checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot, runStep: run.runStep, environment }),
        error => error.message === 'CORE_UPGRADE_CHECK_ENVIRONMENT_MISMATCH' &&
          JSON.stringify(error.listEnvironment) === JSON.stringify(recordedList.environment) && error.thisEnvironment.node === environment.node);
      assert.deepEqual(run.calls, []);
      assert.equal(fs.existsSync(logsRoot), false);
    }
    // Same major and OS, other minor version: compared normally.
    assert.equal((await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: logs(), runStep: studentRun(['known A']).runStep,
      environment: { node: `v${major}.0.0`, platform: process.platform } })).status, 'PASS_WITH_KNOWN_FAILURES');

    assert.equal((await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: logs(),
      runStep: studentRun([]).runStep, environment: listEnvironment })).status, 'PASS');

    // A crashed first step must not hide the later steps, and it counts as new.
    const crashRun = fakeSteps({ typecheck: { exitCode: 2, output: 'Segmentation fault\n' } });
    const crash = await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: logs(), runStep: crashRun.runStep });
    assert.equal(crash.status, 'RERUN_REQUIRED', 'a first run with new failures asks for one rerun');
    assert.deepEqual(crash.newFailures, ['typecheck|EXIT_NONZERO_NO_PARSED_FAILURE']);
    assert.deepEqual(crashRun.calls, allSteps);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('a first check with new failures asks for one rerun in a new logs folder; the rerun decides; both records are kept', async () => {
  const value = fixture(withCheckScript);
  try {
    const clean = cleanRelease(value);
    const listPath = path.join(value.parent, 'known.json');
    await recordKnownCheckFailures({ repoRoot: clean, outputPath: listPath, logsRoot: path.join(value.parent, 'logs-record'),
      runStep: fakeSteps({ test: { exitCode: 1, output: specFailures(['known A'], path.join(clean, 'tests', 'x.test.ts')) } }).runStep });
    const created = await createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit, knownFailuresPath: listPath });
    await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: created.kitManifestSHA256 });
    fs.mkdirSync(path.join(value.repo, 'node_modules'));
    const run = names => fakeSteps({ test: { exitCode: 1, output: specFailures(names, path.join(value.repo, 'tests', 'x.test.ts'), 2) } }).runStep;
    const logs = name => path.join(value.parent, name);
    const check = (logsRoot, runStep, previousLogsRoot) => checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot, runStep,
      ...(previousLogsRoot ? { previousLogsRoot } : {}) });
    const record = folder => JSON.parse(fs.readFileSync(path.join(folder, 'check-result.json'), 'utf8'));

    // 1. First run: a new failure asks for a rerun, with the full command; nothing counts as a pass yet.
    const first = await check(logs('check-1'), run(['known A', 'flaky one']));
    assert.equal(first.status, 'RERUN_REQUIRED');
    assert.equal(first.attempt, 1);
    assert.deepEqual(withoutCause(first.newFailures), ['test|tests/x.test.ts|flaky one']);
    assert.equal(first.rerunLogs, `${logs('check-1')}-rerun`);
    assert.equal(first.rerunCommand, `node ${path.join(path.resolve(value.kit), 'core-upgrade-kit.mjs')} check --repo ${path.resolve(value.repo)} --kit ${path.resolve(value.kit)} --logs ${logs('check-1')}-rerun --previous-logs ${logs('check-1')}`);
    assert.ok(first.summaryZh.includes(first.rerunCommand), 'the Chinese summary carries the exact command');
    assert.match(first.summaryZh, /再跑一次[\s\S]*不准记成 PASS/);
    const firstRecordBytes = fs.readFileSync(path.join(logs('check-1'), 'check-result.json'));
    assert.deepEqual([record(logs('check-1')).attempt, record(logs('check-1')).status], [1, 'RERUN_REQUIRED']);

    // Rerun without the new failure: counted as a pass, and both records stay.
    const rerun = await check(first.rerunLogs, run(['known A']), logs('check-1'));
    assert.equal(rerun.status, 'PASS_WITH_KNOWN_FAILURES');
    assert.deepEqual([rerun.attempt, rerun.passedOnRerun], [2, true]);
    assert.deepEqual(rerun.previousNewFailures, first.newFailures);
    assert.match(rerun.summaryZh, /重跑没有再出现，按规定视为通过/);
    assert.deepEqual(fs.readFileSync(path.join(logs('check-1'), 'check-result.json')), firstRecordBytes, 'the first record is not overwritten');
    const second = record(first.rerunLogs);
    assert.deepEqual([second.attempt, second.status, second.previousLogs, second.previousResultSha256], [2, 'PASS_WITH_KNOWN_FAILURES', logs('check-1'), sha256(firstRecordBytes)]);
    assert.ok(fs.existsSync(path.join(logs('check-1'), 'test.log')) && fs.existsSync(path.join(first.rerunLogs, 'test.log')), 'both runs keep their logs');

    // 2. New failures again on the rerun: stop and contact the teacher, naming both log folders.
    const again = await check(logs('check-2'), run(['known A', 'real regression']));
    assert.equal(again.status, 'RERUN_REQUIRED');
    const stop = await check(logs('check-2-rerun'), run(['known A', 'real regression', 'another']), logs('check-2'));
    assert.equal(stop.status, 'NEW_FAILURES');
    assert.deepEqual(withoutCause(stop.repeatedNewFailures), ['test|tests/x.test.ts|real regression']);
    assert.equal(stop.passedOnRerun, false);
    assert.match(stop.summaryZh, /重跑后仍有 2 个[\s\S]*其中 1 个和第一次相同[\s\S]*交给老师/);
    assert.ok(stop.summaryZh.includes(logs('check-2')) && stop.summaryZh.includes(logs('check-2-rerun')));
    assert.equal(record(logs('check-2-rerun')).status, 'NEW_FAILURES');

    // Only one rerun, and only from a first run of this kit that asked for it.
    const refused = previous => assert.rejects(() => check(logs(`bad-${Math.random().toString(16).slice(2)}`), run(['known A']), previous), /CORE_UPGRADE_CHECK_PREVIOUS_INVALID/);
    await refused(logs('check-2-rerun'));   // a rerun cannot start a third run
    await refused(first.rerunLogs);         // a passed rerun
    const passedFirst = await check(logs('check-3'), run(['known A']));
    assert.equal(passedFirst.status, 'PASS_WITH_KNOWN_FAILURES');
    await refused(logs('check-3'));         // a first run that passed asks for no rerun
    await refused(logs('missing'));
    fs.mkdirSync(logs('tampered'));
    fs.writeFileSync(path.join(logs('tampered'), 'check-result.json'), JSON.stringify({ ...record(logs('check-2')), kitManifestSHA256: 'f'.repeat(64) }));
    await refused(logs('tampered'));        // another kit's record
    await assert.rejects(() => check(logs('check-1'), run(['known A']), logs('check-2')), /CORE_UPGRADE_CHECK_LOGS_INVALID/, 'the rerun needs a new folder');
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('a changed known-failure list, or one from another release, is refused', async () => {
  const value = fixture(withCheckScript);
  try {
    const listPath = path.join(value.parent, 'known.json');
    await recordKnownCheckFailures({ repoRoot: cleanRelease(value), outputPath: listPath, logsRoot: path.join(value.parent, 'logs-a'),
      runStep: fakeSteps({ test: { exitCode: 1, output: specFailures(['known A'], 'tests/x.test.ts') } }).runStep });
    await createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit, knownFailuresPath: listPath });
    const shipped = path.join(value.kit, 'known-check-failures.json');
    const original = fs.readFileSync(shipped, 'utf8');
    fs.writeFileSync(shipped, original.replace('"failures": [', '"failures": [\n    "test|tests/x.test.ts|added by hand",'));
    await assert.rejects(() => planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit }), /CORE_UPGRADE_KNOWN_FAILURES_MISMATCH/);
    fs.rmSync(shipped);
    await assert.rejects(() => planCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit }), /CORE_UPGRADE_FILE_MISSING/);

    // Recorded on the old release: its fingerprint is not the kit's target.
    const oldList = path.join(value.parent, 'known-old.json');
    await recordKnownCheckFailures({ repoRoot: cleanRelease(value, 'old-release', value.from), outputPath: oldList,
      logsRoot: path.join(value.parent, 'logs-b'), runStep: fakeSteps({}).runStep });
    const otherKit = path.join(value.parent, 'kit-old-list');
    await assert.rejects(() => createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: otherKit, knownFailuresPath: oldList }),
      /CORE_UPGRADE_KNOWN_FAILURES_MISMATCH/);
    assert.equal(fs.existsSync(otherKit), false);

    // A list must carry a cause for every test failure and a valid environment; the old format is refused.
    const valid = JSON.parse(fs.readFileSync(listPath, 'utf8'));
    const knownId = valid.failures[0];
    const variants = {
      oldFormat: { ...valid, schemaVersion: '1.0.0', failures: [knownId.replace(/\|cause:[0-9a-f]{16}$/, '')] },
      noCause: { ...valid, failures: [knownId.replace(/cause:[0-9a-f]{16}$/, 'cause:NONE')] },
      withoutCause: { ...valid, failures: [knownId.replace(/\|cause:[0-9a-f]{16}$/, '')] },
      unparsedStep: { ...valid, failures: ['test|EXIT_NONZERO_NO_PARSED_FAILURE'] },
      noEnvironment: Object.fromEntries(Object.entries(valid).filter(([key]) => key !== 'environment')),
      badNode: { ...valid, environment: { node: '24', platform: 'win32' } },
      badPlatform: { ...valid, environment: { node: 'v24.19.0', platform: 'windows' } },
      extraKey: { ...valid, environment: { ...valid.environment, arch: 'x64' } },
    };
    for (const [name, list] of Object.entries(variants)) {
      const file = path.join(value.parent, `known-${name}.json`), out = path.join(value.parent, `kit-${name}`);
      fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
      await assert.rejects(() => createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: out, knownFailuresPath: file }),
        /CORE_UPGRADE_KNOWN_FAILURES_INVALID/, name);
      assert.equal(fs.existsSync(out), false, name);
    }
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('check refuses missing dependencies, bad log folders, a changed check script and unreadable records', async () => {
  const value = await preparedFixture(withCheckScript);
  try {
    await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    const args = logsRoot => ({ repoRoot: value.repo, kitRoot: value.kit, logsRoot, runStep: fakeSteps({}).runStep });
    await assert.rejects(() => checkUpgradedRepo(args(path.join(value.parent, 'logs-1'))), /CORE_UPGRADE_CHECK_DEPENDENCIES_MISSING/);
    fs.mkdirSync(path.join(value.repo, 'node_modules'));
    await assert.rejects(() => checkUpgradedRepo(args(path.join(value.repo, 'check-logs'))), /CORE_UPGRADE_CHECK_LOGS_INVALID/);
    fs.mkdirSync(path.join(value.parent, 'already-there'));
    await assert.rejects(() => checkUpgradedRepo(args(path.join(value.parent, 'already-there'))), /CORE_UPGRADE_CHECK_LOGS_INVALID/);
    // A kit without a list: any failure is new.
    const noList = await checkUpgradedRepo({ ...args(path.join(value.parent, 'logs-2')),
      runStep: fakeSteps({ test: { exitCode: 1, output: specFailures(['anything'], 'tests/x.test.ts') } }).runStep });
    assert.equal(noList.status, 'RERUN_REQUIRED', 'a first run with new failures asks for one rerun');
    assert.equal(noList.knownListPresent, false);
    assert.match(noList.summaryZh, /没有已知失败清单/);
    fs.writeFileSync(path.join(value.repo, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { check: 'npm run typecheck' } }) + '\n');
    await assert.rejects(() => checkUpgradedRepo(args(path.join(value.parent, 'logs-3'))), /CORE_UPGRADE_CHECK_SCRIPT_CHANGED/);

    const clean = cleanRelease(value);
    const output = path.join(value.parent, 'unparsed.json');
    await assert.rejects(() => recordKnownCheckFailures({ repoRoot: clean, outputPath: output, logsRoot: path.join(value.parent, 'logs-4'),
      runStep: fakeSteps({ 'test:cloud-build': { exitCode: 1, output: 'killed\n' } }).runStep }), /CORE_UPGRADE_CHECK_RECORD_UNPARSED/);
    assert.equal(fs.existsSync(output), false);
    // A failure whose cause cannot be read is not written into a list either; the error names it.
    await assert.rejects(() => recordKnownCheckFailures({ repoRoot: clean, outputPath: output, logsRoot: path.join(value.parent, 'logs-4b'),
      runStep: fakeSteps({ test: { exitCode: 1, output: '✖ failing tests:\n\ntest at tests/x.test.ts:3:1\n✖ silent (1ms)\n' } }).runStep }),
      error => error.message === 'CORE_UPGRADE_CHECK_RECORD_UNPARSED' && JSON.stringify(error.unparsed) === JSON.stringify(['test|tests/x.test.ts|silent|cause:NONE']));
    assert.equal(fs.existsSync(output), false);
    await assert.rejects(() => recordKnownCheckFailures({ repoRoot: clean, outputPath: path.join(clean, 'inside.json'),
      logsRoot: path.join(value.parent, 'logs-5'), runStep: fakeSteps({}).runStep }), /CORE_UPGRADE_CHECK_OUTPUT_INVALID/);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('check really runs the four npm steps one by one (no && short-circuit), with stderr kept in place', async () => {
  // The test step fails one test and one whole file. The file's error goes to stderr before its
  // ✖ line on stdout, as with a crashed test file: its cause is only readable if the streams are merged.
  const stepScript = [
    "import fs from 'node:fs';",
    'const step = process.argv[2];',
    "if (step === 'test') {",
    "  fs.writeSync(1, '\\u2714 fine (1ms)\\n');",
    "  fs.writeSync(2, 'Error: REGISTERED_E2E_TEST_REQUIRED\\n    at file:///x/tests/e2e.test.mjs:10:30\\n\\nNode.js v24\\n');",
    "  fs.writeSync(1, '\\u2716 tests/e2e.test.mjs (5ms)\\n\\u2716 failing tests:\\n\\ntest at tests/x.test.ts:3:1\\n\\u2716 known real failure (1.5ms)\\n  Error: real boom\\n\\ntest at tests/e2e.test.mjs:1:1\\n\\u2716 tests/e2e.test.mjs (5ms)\\n  \\'test failed\\'\\n');",
    '  process.exit(1);',
    '}',
    "console.log('ok ' + step);",
  ].join('\n') + '\n';
  const value = fixture(({ from, to }) => {
    for (const root of [from, to]) {
      write(root, 'step.mjs', stepScript);
      write(root, 'package.json', JSON.stringify({ name: 'fixture', scripts: { check: checkScriptValue,
        typecheck: 'node step.mjs typecheck', test: 'node step.mjs test',
        'test:cloud-build': 'node step.mjs cloud-build', 'test:student-core-upgrade': 'node step.mjs core-upgrade' } }, null, 2) + '\n');
    }
  });
  try {
    const listPath = path.join(value.parent, 'known.json');
    const recordLogs = path.join(value.parent, 'logs-record');
    const recorded = await recordKnownCheckFailures({ repoRoot: cleanRelease(value), outputPath: listPath, logsRoot: recordLogs });
    assert.equal(recorded.failures, 2, 'both failures have a readable cause, so record accepts them');
    assert.deepEqual(Object.values(recorded.steps).map(step => step.exitCode), [0, 1, 0, 0]);
    assert.match(fs.readFileSync(path.join(recordLogs, 'test-student-core-upgrade.log'), 'utf8'), /ok core-upgrade/);
    assert.match(fs.readFileSync(path.join(recordLogs, 'test.log'), 'utf8'), /REGISTERED_E2E_TEST_REQUIRED[\s\S]*✖ tests\/e2e\.test\.mjs \(5ms\)[\s\S]*✖ failing tests:/,
      'stderr stays before the ✖ line it belongs to');
    assert.ok(JSON.parse(fs.readFileSync(listPath, 'utf8')).failures.every(id => /\|cause:[0-9a-f]{16}$/.test(id)));
    const created = await createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit, knownFailuresPath: listPath });
    await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: created.kitManifestSHA256 });
    fs.mkdirSync(path.join(value.repo, 'node_modules'));
    const result = await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: path.join(value.parent, 'logs-check') });
    assert.equal(result.status, 'PASS_WITH_KNOWN_FAILURES');
    assert.deepEqual(result.newFailures, []);
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('CLI: a one-off new failure exits 1 with RERUN_REQUIRED; running the printed command passes with exit 0', async () => {
  // The test step prints a known failure, plus a one-off failure only while NEXREP_TEST_ONE_OFF is set.
  const stepScript = [
    "import fs from 'node:fs';",
    'const step = process.argv[2];',
    "if (step === 'test') {",
    "  const oneOff = process.env.NEXREP_TEST_ONE_OFF ? '\\ntest at tests/y.test.ts:4:1\\n\\u2716 one-off crash (2ms)\\n  Error: SYNTHETIC_ONE_OFF\\n' : '';",
    "  fs.writeSync(1, '\\u2716 failing tests:\\n\\ntest at tests/x.test.ts:3:1\\n\\u2716 known real failure (1.5ms)\\n  Error: real boom\\n' + oneOff);",
    '  process.exit(1);',
    '}',
    "console.log('ok ' + step);",
  ].join('\n') + '\n';
  const value = fixture(({ from, to }) => {
    for (const root of [from, to]) {
      write(root, 'step.mjs', stepScript);
      write(root, 'package.json', JSON.stringify({ name: 'fixture', scripts: { check: checkScriptValue,
        typecheck: 'node step.mjs typecheck', test: 'node step.mjs test',
        'test:cloud-build': 'node step.mjs cloud-build', 'test:student-core-upgrade': 'node step.mjs core-upgrade' } }, null, 2) + '\n');
    }
  });
  try {
    const listPath = path.join(value.parent, 'known.json');
    await recordKnownCheckFailures({ repoRoot: cleanRelease(value), outputPath: listPath, logsRoot: path.join(value.parent, 'logs-record') });
    const created = await createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit, knownFailuresPath: listPath });
    await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: created.kitManifestSHA256 });
    fs.mkdirSync(path.join(value.repo, 'node_modules'));
    const runner = path.join(value.kit, 'core-upgrade-kit.mjs');
    const cli = (args, env = {}) => {
      try { return { code: 0, out: execFileSync(process.execPath, [runner, ...args], { cwd: value.repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } }) }; }
      catch (error) { return { code: error.status, out: String(error.stdout) }; }
    };
    const first = cli(['check', '--repo', value.repo, '--kit', value.kit, '--logs', path.join(value.parent, 'cli-1')], { NEXREP_TEST_ONE_OFF: '1' });
    assert.equal(first.code, 1);
    const firstResult = JSON.parse(first.out);
    assert.equal(firstResult.status, 'RERUN_REQUIRED');
    // The printed command, exactly as a student would copy it (no spaces in these paths, so a plain split is exact).
    const [node, script, ...args] = firstResult.rerunCommand.split(' ');
    assert.equal(node, 'node');
    assert.equal(script, path.join(path.resolve(value.kit), 'core-upgrade-kit.mjs'));
    const second = cli(args);
    assert.equal(second.code, 0);
    const secondResult = JSON.parse(second.out);
    assert.deepEqual([secondResult.status, secondResult.attempt, secondResult.passedOnRerun], ['PASS_WITH_KNOWN_FAILURES', 2, true]);
    assert.ok(fs.existsSync(path.join(value.parent, 'cli-1', 'check-result.json')) && fs.existsSync(path.join(value.parent, 'cli-1-rerun', 'check-result.json')));
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('the one rerun is bound to the same code, the fixed -rerun folder, the same environment, and one use only', async () => {
  const value = fixture(withCheckScript);
  try {
    const clean = cleanRelease(value);
    const listPath = path.join(value.parent, 'known.json');
    await recordKnownCheckFailures({ repoRoot: clean, outputPath: listPath, logsRoot: path.join(value.parent, 'logs-record'),
      runStep: fakeSteps({ test: { exitCode: 1, output: specFailures(['known A'], path.join(clean, 'tests', 'x.test.ts')) } }).runStep });
    const created = await createCoreUpgradeKit({ fromRoot: value.from, toRoot: value.to, outputRoot: value.kit, knownFailuresPath: listPath });
    await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: created.kitManifestSHA256 });
    fs.mkdirSync(path.join(value.repo, 'node_modules'));
    const run = names => fakeSteps({ test: { exitCode: 1, output: specFailures(names, path.join(value.repo, 'tests', 'x.test.ts'), 2) } }).runStep;
    const logs = name => path.join(value.parent, name);
    const check = (logsRoot, runStep, previousLogsRoot, environment) => checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot, runStep,
      ...(previousLogsRoot ? { previousLogsRoot } : {}), ...(environment ? { environment } : {}) });
    const first = await check(logs('c1'), run(['known A', 'one-off']));
    assert.equal(first.status, 'RERUN_REQUIRED');
    const record = JSON.parse(fs.readFileSync(path.join(logs('c1'), 'check-result.json'), 'utf8'));
    assert.deepEqual(Object.keys(record.inputFingerprint).sort(), ['files', 'method', 'sha256']);
    assert.equal(record.inputFingerprint.method, 'walk', 'not a git repo: every file except node_modules and .git');

    // 3. Only the fixed "<first>-rerun" folder is accepted.
    await assert.rejects(() => check(logs('c1-second'), run(['known A']), logs('c1')), /CORE_UPGRADE_CHECK_RERUN_LOGS_INVALID/);
    // 1. A source or test file changed after the first run: not a rerun "as it was". A new file counts too.
    const source = path.join(value.repo, 'core', 'protected.txt'), original = fs.readFileSync(source);
    fs.writeFileSync(source, Buffer.concat([original, Buffer.from('changed after the first check\n')]));
    await assert.rejects(() => check(`${logs('c1')}-rerun`, run(['known A']), logs('c1')), /CORE_UPGRADE_CHECK_RERUN_INPUT_CHANGED/);
    fs.writeFileSync(source, original);
    write(value.repo, 'tests/extra.test.ts', '// added after the first check\n');
    await assert.rejects(() => check(`${logs('c1')}-rerun`, run(['known A']), logs('c1')), /CORE_UPGRADE_CHECK_RERUN_INPUT_CHANGED/);
    fs.rmSync(path.join(value.repo, 'tests', 'extra.test.ts'));
    fs.rmdirSync(path.join(value.repo, 'tests'));
    assert.equal(fs.existsSync(`${logs('c1')}-rerun`), false, 'a refused rerun leaves no folder');
    assert.equal(fs.existsSync(path.join(logs('c1'), 'rerun-claimed.json')), false, 'a refused rerun does not use up the first record');

    // Back to the exact first state: the one rerun is allowed and claims the first record.
    const rerun = await check(`${logs('c1')}-rerun`, run(['known A']), logs('c1'));
    assert.deepEqual([rerun.status, rerun.passedOnRerun], ['PASS_WITH_KNOWN_FAILURES', true]);
    const claim = JSON.parse(fs.readFileSync(path.join(logs('c1'), 'rerun-claimed.json'), 'utf8'));
    assert.equal(claim.rerunLogs, `${logs('c1')}-rerun`);
    assert.deepEqual(claim.inputFingerprint, record.inputFingerprint);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(`${logs('c1')}-rerun`, 'check-result.json'), 'utf8')).inputFingerprint, record.inputFingerprint);
    // 2. The same first record cannot be used again: the folder exists, and even after deleting it the claim stays.
    await assert.rejects(() => check(`${logs('c1')}-rerun`, run(['known A']), logs('c1')), /CORE_UPGRADE_CHECK_LOGS_INVALID/);
    fs.rmSync(`${logs('c1')}-rerun`, { recursive: true, force: true });
    await assert.rejects(() => check(`${logs('c1')}-rerun`, run(['known A']), logs('c1')), /CORE_UPGRADE_CHECK_PREVIOUS_ALREADY_USED/);

    // In a git repo, ignored test output does not count; a changed source file does.
    git(value.repo, 'init', '-q');
    write(value.repo, '.gitignore', 'node_modules/\ntest-output/\n');
    const g1 = await check(logs('g1'), run(['known A', 'one-off']));
    assert.equal(g1.status, 'RERUN_REQUIRED');
    assert.equal(JSON.parse(fs.readFileSync(path.join(logs('g1'), 'check-result.json'), 'utf8')).inputFingerprint.method, 'git');
    write(value.repo, 'test-output/report.json', '{"written":"by a test"}\n');
    write(value.repo, 'core/protected.txt', 'edited in git repo\n');
    await assert.rejects(() => check(`${logs('g1')}-rerun`, run(['known A']), logs('g1')), /CORE_UPGRADE_CHECK_RERUN_INPUT_CHANGED/);
    fs.writeFileSync(source, original);
    assert.equal((await check(`${logs('g1')}-rerun`, run(['known A']), logs('g1'))).status, 'PASS_WITH_KNOWN_FAILURES', 'ignored output only: same input');
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});

test('the rerun must use the same Node major version and OS as the first run', async () => {
  // A kit without a known-failure list, so the list's own environment check does not apply.
  const value = await preparedFixture(withCheckScript);
  try {
    await applyCoreUpgrade({ repoRoot: value.repo, kitRoot: value.kit, approvedKitManifestSHA256: value.created.kitManifestSHA256 });
    fs.mkdirSync(path.join(value.repo, 'node_modules'));
    const failing = fakeSteps({ test: { exitCode: 1, output: specFailures(['anything'], 'tests/x.test.ts') } }).runStep;
    const first = path.join(value.parent, 'e1');
    const here = { node: process.version, platform: process.platform };
    assert.equal((await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: first, runStep: failing, environment: here })).status, 'RERUN_REQUIRED');
    const major = Number(process.version.slice(1).split('.')[0]);
    for (const environment of [{ node: `v${major - 2}.1.0`, platform: here.platform }, { node: here.node, platform: here.platform === 'win32' ? 'darwin' : 'win32' }]) {
      await assert.rejects(() => checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: `${first}-rerun`, previousLogsRoot: first,
        runStep: failing, environment }), /CORE_UPGRADE_CHECK_RERUN_ENVIRONMENT_MISMATCH/);
    }
    assert.equal(fs.existsSync(path.join(first, 'rerun-claimed.json')), false, 'refused before claiming');
    const same = await checkUpgradedRepo({ repoRoot: value.repo, kitRoot: value.kit, logsRoot: `${first}-rerun`, previousLogsRoot: first,
      runStep: failing, environment: { node: `v${major}.0.0`, platform: here.platform } });
    assert.equal(same.status, 'NEW_FAILURES', 'same major and OS: the rerun runs (and still fails, so stop)');
  } finally {
    fs.rmSync(value.parent, { recursive: true, force: true });
  }
});
