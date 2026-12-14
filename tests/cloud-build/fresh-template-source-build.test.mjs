import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareBuild } from '../../tools/cloud-build/build-entry.mjs';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const commit = '0123456789abcdef0123456789abcdef01234567';
const digest = value => createHash('sha256').update(value).digest('hex');

function freshTemplateCopy() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nexrep-student-template-'));
  const root = path.join(parent, 'student-private-repo');
  fs.mkdirSync(root, { recursive: true });
  const manifestPath = path.join(sourceRoot, '.student-export-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  fs.copyFileSync(manifestPath, path.join(root, '.student-export-manifest.json'));
  for (const entry of manifest.files) {
    const source = path.join(sourceRoot, ...entry.path.split('/'));
    const destination = path.join(root, ...entry.path.split('/'));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    let bytes = fs.readFileSync(source);
    if (digest(bytes) !== entry.sha256) {
      const normalized = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));
      assert.equal(digest(normalized), entry.sha256, `development source differs from clean export: ${entry.path}`);
      bytes = normalized;
    }
    fs.writeFileSync(destination, bytes);
  }
  assert.equal(fs.existsSync(path.join(root, '.cloud-build')), false);
  return { parent, root };
}

test('fresh GitHub Template root commit seals from the clean export manifest and exact Railway commit', () => {
  const { parent, root } = freshTemplateCopy();
  try {
    const result = prepareBuild(root, commit);
    assert.equal(result.status, 'VERIFIED_LOCAL_REFERENCE_BUILD_ONLY');
    assert.equal(result.studentCommit, commit);
    assert.deepEqual(result.sourceRevision, { kind: 'GIT_COMMIT', commit });
    assert.equal(fs.existsSync(path.join(root, '.cloud-build/origin.json')), true);
    assert.equal(fs.existsSync(path.join(root, '.cloud-build/build.json')), true);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('fresh template permits a reviewed extension but rejects a protected pre-build change', () => {
  const allowed = freshTemplateCopy();
  try {
    const extension = path.join(allowed.root, 'extensions/classroom-demo');
    const files = new Map([
      ['extension.json', '{"id":"classroom-demo"}\n'],
      ['README.md', '# Classroom demo\n'],
      ['pages/index.html', '<!doctype html><title>Classroom demo</title>\n'],
      ['pages/demo.js', 'export const ready = true;\n'],
      ['api/index.ts', 'export const handle = () => ({ status: 200 });\n'],
      ['employees/booking-helper.json', '{"id":"booking-helper"}\n'],
      ['tests/contract.test.mjs', 'export const synthetic = true;\n'],
    ]);
    for (const [relative, value] of files) {
      const target = path.join(extension, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, value);
    }
    const studentPage = path.join(allowed.root, 'apps/dashboard/public/student/classroom.js');
    fs.mkdirSync(path.dirname(studentPage), { recursive: true });
    fs.writeFileSync(studentPage, 'export const classroom = true;\n');
    const result = prepareBuild(allowed.root, commit);
    assert.equal(result.studentCommit, commit);
    const seal = JSON.parse(fs.readFileSync(path.join(allowed.root, '.cloud-build/build.json'), 'utf8'));
    for (const relative of files.keys()) {
      assert.equal(seal.files.some(file => file.path === `extensions/classroom-demo/${relative}`), true, relative);
    }
    assert.equal(seal.files.some(file => file.path === 'apps/dashboard/public/student/classroom.js'), true);
    const context = fs.readFileSync(path.join(allowed.root, '.dockerignore'), 'utf8').split(/\r?\n/);
    assert.equal(context.includes('!extensions/**'), true);
    assert.equal(context.includes('!apps/dashboard/public/student/**'), true);
  } finally {
    fs.rmSync(allowed.parent, { recursive: true, force: true });
  }

  const protectedCopy = freshTemplateCopy();
  try {
    fs.appendFileSync(path.join(protectedCopy.root, 'README.md'), '\nunauthorized protected edit\n');
    assert.throws(() => prepareBuild(protectedCopy.root, commit), /SOURCE_PROTECTED_CHANGE/);
  } finally {
    fs.rmSync(protectedCopy.parent, { recursive: true, force: true });
  }
});

test('dynamic extension context remains fail closed for unapproved and private paths', () => {
  const unapproved = freshTemplateCopy();
  try {
    const target = path.join(unapproved.root, 'extensions/classroom-demo/notes.txt');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'not an approved extension path\n');
    assert.throws(() => prepareBuild(unapproved.root, commit), /SOURCE_OUTSIDE_INVENTORY/);
  } finally {
    fs.rmSync(unapproved.parent, { recursive: true, force: true });
  }

  const privateFile = freshTemplateCopy();
  try {
    const target = path.join(privateFile.root, 'extensions/classroom-demo/.env');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'SECRET=synthetic-test-value\n');
    assert.throws(() => prepareBuild(privateFile.root, commit), /SOURCE_PRIVATE_PATH_REJECTED/);
  } finally {
    fs.rmSync(privateFile.parent, { recursive: true, force: true });
  }
});

test('fresh template refuses a missing, placeholder or malformed build commit', () => {
  for (const invalid of ['', '0'.repeat(40), 'not-a-real-commit']) {
    const { parent, root } = freshTemplateCopy();
    try {
      assert.throws(() => prepareBuild(root, invalid), /EXACT_BUILD_COMMIT_REQUIRED/);
      assert.equal(fs.existsSync(path.join(root, '.cloud-build')), false);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  }
});

test('fresh template reports a fixed code when Docker context omits a manifest file', () => {
  const { parent, root } = freshTemplateCopy();
  try {
    fs.rmSync(path.join(root, 'README.md'));
    assert.throws(() => prepareBuild(root, commit), /STUDENT_SOURCE_CONTEXT_MISSING/);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('checked-in Railway policy and Docker context cover the sealed student source', () => {
  const railway = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'railway.json'), 'utf8'));
  assert.equal(railway.build.dockerfilePath, 'Dockerfile');
  assert.equal(railway.deploy.startCommand, 'node --import tsx deploy/railway/start.mjs');
  assert.equal(railway.deploy.healthcheckPath, '/healthz');
  assert.equal(railway.deploy.healthcheckTimeout, 300);
  assert.equal(railway.deploy.restartPolicyType, 'NEVER');
  assert.equal(railway.deploy.cronSchedule, null);
  assert.deepEqual(railway.deploy.multiRegionConfig, { 'asia-southeast1-eqsg3a': { numReplicas: 1 } });

  const dockerfile = fs.readFileSync(path.join(sourceRoot, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /ARG RAILWAY_GIT_COMMIT_SHA/);
  assert.match(dockerfile, /build \/app "\$RAILWAY_GIT_COMMIT_SHA"/);
  assert.doesNotMatch(dockerfile, /STUDENT_SOURCE_COMMIT|NEXREP_INTERNAL_REFERENCE_CORE_SHA256|NEXREP_INTERNAL_HANDOFF_MANIFEST_SHA256/);

  const manifest = JSON.parse(fs.readFileSync(path.join(sourceRoot, '.student-export-manifest.json'), 'utf8'));
  const rules = new Set(fs.readFileSync(path.join(sourceRoot, '.dockerignore'), 'utf8').split(/\r?\n/));
  assert.equal(rules.has('!.student-export-manifest.json'), true);
  for (const entry of manifest.files) assert.equal(rules.has(`!${entry.path}`), true, `Docker context missing ${entry.path}`);
  assert.equal(rules.has('!extensions/**'), true);
  assert.equal(rules.has('!apps/dashboard/public/student/**'), true);
});
