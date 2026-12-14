import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('fresh License verification precedes Owner private storage without widening admission', async () => {
  const source = await readFile(new URL('../../deploy/railway/start.mjs', import.meta.url), 'utf8');
  const freshRefresh = source.indexOf("if(fresh){\n    startupStage = 'LICENSE_STARTUP_VERIFY'");
  const ownerStorage = source.indexOf("const ownerAuthDirectory=join(config.paths.privateConfig,'owner-auth')");
  assert.ok(freshRefresh >= 0 && ownerStorage > freshRefresh);
  assert.match(source, /try \{ await license\.refresh\(\{ startup: true \}\); \}/);
  assert.doesNotMatch(source.slice(freshRefresh, ownerStorage), /control\(\(\) => license\.refresh/);
  assert.match(source, /if\(!coldResumed&&!freshLicenseStartupAttempted\)/);
  assert.match(source, /if\(fresh\)await prepareStudentStorage\(config,license,observe\);\n        else await control\(\(\)=>prepareStudentStorage\(config,license,observe\)\);/);

  const admission = await readFile(new URL('../../core/student-update/cloud-control-admission.ts', import.meta.url), 'utf8');
  assert.match(admission, /!\['license','lost\+found'\]\.includes\(n\)/);
  assert.doesNotMatch(admission, /private-config/);

  const storage = await readFile(new URL('../../deploy/railway/storage.ts', import.meta.url), 'utf8');
  assert.match(storage, /entries\.some\(name => !\['lost\+found', 'license', 'private-config'\]\.includes\(name\)\)/);
  assert.match(storage, /await verifyFreshOwnerAuth\(config\)/);
  assert.match(storage, /new Set\(\['cloud-owner\.json','cloud-owner\.next','cloud-owner-claim\.lock','owner-recovery-audit\.jsonl'\]\)/);
  assert.match(storage, /license\.assertReady\(\)/);
});
