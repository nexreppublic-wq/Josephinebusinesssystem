import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';

import {StudentChannelSetup} from '../../apps/dashboard/student-channel-setup.js';
import {StudentMetaAdsWriteRuntimeRegistry} from '../../apps/dashboard/student-meta-ads-write-http.js';
import {currentStudentMetaAdsBinding} from '../../integrations/meta-ads/student-controlled-write-vault.js';
import {activateSyntheticPortableCompanyBrain} from '../helpers/portable-company-brain-lifecycle.js';
import {createTestDatabase} from '../helpers/workflow-test-context.js';

// v2.3.3 Owner decision 2026-11-07: a new Brain of the same Workspace+Company keeps the Meta READ setup with no
// re-save, and (M1) its write setup, ads_management proof and Enable. Another Company must set Meta READ up again and
// may save it as a new setup.
// Uses the real encrypted Meta READ Vault of the Student cloud (StudentChannelSetup), synthetic values only.

const ORIGIN='https://student.example.test',NOW='2026-11-07T02:00:00.000Z';
const CREDENTIALS={metaAdsAppId:'10001',businessId:'20001',adAccountId:'123456',graphApiVersion:'v23.0',
  expectedCurrency:'MYR',expectedTimezone:'Asia/Kuala_Lumpur',
  metaAdsAppSecret:'synthetic-meta-ads-app-secret-only',systemUserAccessToken:'synthetic-meta-ads-system-user-token-only'};

const permissionFetch=(async(input:URL|string|Request)=>{
  const url=new URL(String(input));
  if(url.pathname.endsWith('/me/permissions'))return Response.json({data:[{permission:'ads_management',status:'granted'}]});
  return Response.json({error:{message:'unexpected synthetic route'}},{status:404});
}) as typeof fetch;

async function fixture(){
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-v233-meta-read-'));
  const companyId=randomUUID();await activateSyntheticPortableCompanyBrain(database,companyId);
  const first=await currentStudentMetaAdsBinding(database);assert.ok(first);
  const setup=new StudentChannelSetup(database,join(root,'channels'),ORIGIN);await setup.initialize();
  await setup.saveMetaCredentials(CREDENTIALS);
  const read=await setup.metaManager();
  const saved=(await setup.metaStatus()).status;assert.ok(saved.connectionId);
  await read.repository.markConnected(first.workspaceId,saved.connectionId,NOW);
  await read.enableReadOnly();
  const registry=new StudentMetaAdsWriteRuntimeRegistry({database,root:join(root,'write'),publicOrigin:ORIGIN,
    ownerActor:'student-workspace-owner',fetchImpl:permissionFetch,encryptedReadManager:()=>setup.metaManager(false)});
  const runtime=await registry.runtimeForCurrentBinding();assert.ok(runtime);
  await runtime.controlled.configure({maximumDailyMyr:'9.00',maximumWritesPerDay:6},'CONFIGURE META ADS CONTROLLED WRITE');
  await runtime.controlled.verifyAdsManagementPermission();
  await runtime.controlled.enable('ENABLE PAUSED META ADS WRITE');
  assert.equal((await runtime.controlled.status()).writeCapability,true);
  assert.equal(await registry.controlledWriteState(),'CONFIGURED');
  const envelopePath=join(root,'channels','meta-ads.json');
  return {database,root,companyId,first,setup,registry,runtime,envelopePath,envelope:await readFile(envelopePath,'utf8'),
    configuration:await read.readConfiguration()};
}

test('Meta READ: a new Brain of the same Company keeps the READ setup, ads_management proof and Enable without a re-save',async()=>{
  const f=await fixture();
  try{
    await activateSyntheticPortableCompanyBrain(f.database,f.companyId,{revision:'2',packageId:randomUUID()});
    const next=await currentStudentMetaAdsBinding(f.database);assert.ok(next);
    assert.notEqual(next.activeVersionId,f.first.activeVersionId);assert.equal(next.companyId,f.companyId);
    // READ setup: still configured, READ_ONLY and verified for the current Brain.
    const {status,unavailableCode}=await f.setup.metaStatus();
    assert.equal(unavailableCode,null);assert.equal(status.configured,true);assert.equal(status.state,'READ_ONLY');
    assert.equal(status.activeBrainVerified,true);assert.equal(status.boundCompanyId,f.companyId);
    const configuration=await (await f.setup.metaManager()).readConfiguration();
    assert.equal(configuration.connectionId,f.configuration.connectionId);
    assert.equal(configuration.credentialRevision,f.configuration.credentialRevision,'same credential revision');
    assert.equal(await readFile(f.envelopePath,'utf8'),f.envelope,'the encrypted READ record was not re-saved');
    // Write (M1): same runtime, budget kept, ads_management proof and Enable kept.
    const runtime=await f.registry.runtimeForCurrentBinding();assert.ok(runtime);
    assert.strictEqual(runtime.controlled,f.runtime.controlled);
    const control=await runtime.controlled.status();
    assert.equal(control.maximumDailyMyr,'9.00');assert.equal(control.writeCapability,true);
    assert.equal(await f.registry.controlledWriteState(),'CONFIGURED');
    // Emergency OFF still applies at once.
    await runtime.controlled.emergencyOff();assert.equal((await runtime.controlled.status()).writeCapability,false);
  }finally{await f.database.close();await rm(f.root,{recursive:true,force:true});}
});

test('Meta READ: another Company cannot use the first Company READ setup or write Enable, and may save Meta READ again as a new setup',async()=>{
  const f=await fixture();
  // One Student master holds one Company only (COMPANY_ID_CONFLICT), so another Company of the same Workspace comes
  // with another database on the same private files (the Meta READ Vault and the write root).
  const otherDatabase=await createTestDatabase();
  try{
    await otherDatabase.query('UPDATE meta_workspaces SET id=$1 WHERE deployment_default=true',[f.first.workspaceId]);
    const otherCompanyId=randomUUID();
    await activateSyntheticPortableCompanyBrain(otherDatabase,otherCompanyId,{packageId:randomUUID(),businessName:'Other Synthetic Company'});
    const next=await currentStudentMetaAdsBinding(otherDatabase);assert.ok(next);
    assert.equal(next.workspaceId,f.first.workspaceId);assert.equal(next.companyId,otherCompanyId);
    const setup=new StudentChannelSetup(otherDatabase,join(f.root,'channels'),ORIGIN);await setup.initialize();
    const {status,unavailableCode}=await setup.metaStatus();
    assert.equal(status.configured,false);assert.equal(status.activeBrainVerified,false);
    assert.equal(status.connectionId,null);assert.equal(status.publicIdentifiers,null);
    assert.equal(unavailableCode,'OWNER_META_ADS_RECONFIGURATION_REQUIRED','the other Company must set Meta READ up again');
    await assert.rejects((async()=>(await setup.metaManager()).readConfiguration())());
    const registry=new StudentMetaAdsWriteRuntimeRegistry({database:otherDatabase,root:join(f.root,'write'),publicOrigin:ORIGIN,
      ownerActor:'student-workspace-owner',fetchImpl:permissionFetch,encryptedReadManager:()=>setup.metaManager(false)});
    assert.equal(await registry.controlledWriteState(),'NOT_CONFIGURED','the first Company write Enable does not carry over');
    await assert.rejects(registry.runtimeForCurrentBinding());
    assert.equal(await registry.controlledWriteState(),'NOT_CONFIGURED');
    // Nothing is rewritten until the Owner saves again.
    assert.equal(await readFile(f.envelopePath,'utf8'),f.envelope);
    // Owner decision: the Owner may save Meta READ again on the settings page; it is a new setup for this Company.
    const saved=await setup.saveMetaCredentials(CREDENTIALS);
    assert.equal(saved.configured,true);assert.equal(saved.state,'OFF','a new setup starts OFF');
    assert.equal(saved.boundCompanyId,otherCompanyId);assert.equal(saved.activeBrainVerified,true);
    assert.equal((await setup.metaStatus()).unavailableCode,null);
    assert.notEqual(await readFile(f.envelopePath,'utf8'),f.envelope);
    const read=await setup.metaManager();assert.ok(saved.connectionId);
    await read.repository.markConnected(next.workspaceId,saved.connectionId,NOW);
    await read.enableReadOnly();
    const configuration=await read.readConfiguration();
    assert.notEqual(configuration.credentialRevision,f.configuration.credentialRevision,'a new credential revision');
    // Write starts from nothing for this Company: OFF until its own ads_management proof and Enable.
    const runtime=await registry.runtimeForCurrentBinding();assert.ok(runtime);
    assert.equal(runtime.binding.companyId,otherCompanyId);
    const control=await runtime.controlled.status();
    assert.equal(control.writeCapability,false);assert.equal(control.maximumDailyMyr,'10.00');
    assert.equal(await registry.controlledWriteState(),'NOT_CONFIGURED');
  }finally{await f.database.close();await otherDatabase.close();await rm(f.root,{recursive:true,force:true});}
});

test('Meta READ: a malformed READ record stays locked for support review; saving again is refused',async()=>{
  const f=await fixture();
  try{
    await writeFile(f.envelopePath,'{broken-json\n','utf8');
    const setup=new StudentChannelSetup(f.database,join(f.root,'channels'),ORIGIN);await setup.initialize();
    assert.equal((await setup.metaStatus()).unavailableCode,'OWNER_META_ADS_RECONFIGURATION_REQUIRED');
    await assert.rejects(setup.saveMetaCredentials(CREDENTIALS),/RECONFIGURATION_REQUIRED|could not be completed/);
    assert.equal(await readFile(f.envelopePath,'utf8'),'{broken-json\n','the record is not overwritten');
  }finally{await f.database.close();await rm(f.root,{recursive:true,force:true});}
});
