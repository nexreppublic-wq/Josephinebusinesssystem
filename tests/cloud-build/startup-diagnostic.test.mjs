import test from 'node:test';
import assert from 'node:assert/strict';
import { startupFailureDiagnostic } from '../../deploy/railway/startup-diagnostic.mjs';

test('startup diagnostic exposes only fixed stage and symbolic code', () => {
  assert.equal(
    startupFailureDiagnostic('OWNER_AUTH', Error('OWNER_DIRECTORY_INVALID')),
    'STUDENT_CLOUD_STARTUP_FAILED STAGE=OWNER_AUTH CODE=OWNER_DIRECTORY_INVALID',
  );
  const os = Object.assign(Error('operation failed at /data/private-config'), {code:'EACCES'});
  assert.equal(
    startupFailureDiagnostic('LISTENER_START', os),
    'STUDENT_CLOUD_STARTUP_FAILED STAGE=LISTENER_START CODE=EACCES',
  );
});

test('startup diagnostic rejects unknown stages and sensitive free text', () => {
  assert.equal(
    startupFailureDiagnostic('email@example.com', Error('secret path /data/customer')),
    'STUDENT_CLOUD_STARTUP_FAILED STAGE=UNKNOWN CODE=UNKNOWN_ERROR',
  );
  assert.equal(
    startupFailureDiagnostic('OWNER_AUTH', {code:'token-ABC123'}),
    'STUDENT_CLOUD_STARTUP_FAILED STAGE=OWNER_AUTH CODE=UNKNOWN_ERROR',
  );
});

