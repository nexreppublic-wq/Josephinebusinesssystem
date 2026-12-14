import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../../deploy/railway/license-gateway.ts', import.meta.url), 'utf8');

test('active ready License page hides activation controls and leaves only the Dashboard action',()=>{
  assert.match(source,/id="license-heading"/);
  assert.match(source,/id="activation-controls"/);
  assert.match(source,/const active=s\.runtimeState==='LICENSED_BUSINESS_READY'&&s\.state==='ACTIVE'/);
  assert.match(source,/active\?'Cloud license active':'Activate your cloud installation'/);
  assert.match(source,/querySelector\('#activation-controls'\)\.hidden=active/);
  assert.match(source,/querySelector\('#dashboard'\)\.hidden=!active/);
  assert.match(source,/<\/section><p><a id="dashboard" href="\/" hidden>Open Dashboard<\/a><\/p>/);
});

test('onboarding actions remain same-origin POST endpoints when activation is required',()=>{
  assert.match(source,/<form id="otp" method="post" action="\/api\/cloud-license\/send-otp">/);
  assert.match(source,/<form id="activate" method="post" action="\/api\/cloud-license\/activate">/);
  assert.match(source,/<button id="refresh" type="button" disabled>Verify existing license online<\/button>/);
});
