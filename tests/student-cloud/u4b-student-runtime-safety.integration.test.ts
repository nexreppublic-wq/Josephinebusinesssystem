import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {link,mkdir,mkdtemp,readFile,readdir,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {Readable} from 'node:stream';
import {join} from 'node:path';
import test from 'node:test';

import {studentMetaAdsWriteHttp,StudentMetaAdsWriteRuntimeRegistry} from '../../apps/dashboard/student-meta-ads-write-http.js';
import {currentStudentMetaAdsBinding,StudentCompanyPartitionVault,type StudentMetaAdsBinding} from '../../integrations/meta-ads/student-controlled-write-vault.js';
import {canonicalJson} from '../../integrations/meta-ads/write-execution/contracts.js';
import {activateSyntheticPortableCompanyBrain} from '../helpers/portable-company-brain-lifecycle.js';
import {createTestDatabase} from '../helpers/workflow-test-context.js';

const ORIGIN='https://student.example.test';

function responseCapture(){
  let status=0,body='';let headers:Record<string,string>={};
  return {response:{writeHead(value:number,next?:Record<string,string>){status=value;headers=next??{};},
    end(value?:unknown){body+=value===undefined?'':String(value);}} as never,
  result:()=>({status,body,headers})};
}

function post(values:Record<string,string>){
  const request=Readable.from([new URLSearchParams(values).toString()]) as Readable&{method:string;headers:Record<string,string>};
  request.method='POST';request.headers={origin:ORIGIN,'sec-fetch-site':'same-origin','content-type':'application/x-www-form-urlencoded'};
  return request as never;
}

function graphFetch(input:URL|string|Request):Promise<Response>{
  const url=new URL(String(input));
  // TOKEN-SCOPE: the page scopes an Ad on a Page needs are granted too.
  if(url.pathname.endsWith('/me/permissions'))return Promise.resolve(Response.json({data:[{permission:'ads_management',status:'granted'},
    {permission:'pages_show_list',status:'granted'},{permission:'pages_read_engagement',status:'granted'},{permission:'pages_manage_ads',status:'granted'}]}));
  if(/^\/v[^/]+\/act_123456$/.test(url.pathname))return Promise.resolve(Response.json({id:'act_123456',currency:'MYR'}));
  if(url.pathname.endsWith('/adspixels'))return Promise.resolve(Response.json({data:[{id:'1001',name:'Student Pixel'}]}));
  if(url.pathname.endsWith('/customaudiences'))return Promise.resolve(Response.json({data:[]}));
  if(url.pathname.endsWith('/adcreatives'))return Promise.resolve(Response.json({data:[
    {id:'2001',name:'Student ZH',body:'课程建议',object_story_spec:{link_data:{link:'https://student.example.test/landing',
      message:'课程建议',name:'Student ZH',call_to_action:{type:'LEARN_MORE',value:{link:'https://student.example.test/landing'}}}}},
    {id:'2002',name:'Student EN',body:'Course advice',object_story_spec:{link_data:{link:'https://student.example.test/landing',
      message:'Course advice',name:'Student EN',call_to_action:{type:'LEARN_MORE',value:{link:'https://student.example.test/landing'}}}}},
  ]}));
  // PAGE-CHECK: each Creative's page, and the system user's pages with ADVERTISE (read-only GETs).
  if(/^\/v[^/]+\/200[12]$/.test(url.pathname))return Promise.resolve(Response.json({id:url.pathname.split('/').at(-1),object_story_spec:{page_id:'3001'}}));
  if(url.pathname.endsWith('/me/accounts'))return Promise.resolve(Response.json({data:[{id:'3001',tasks:['ADVERTISE','ANALYZE']}]}));
  return Promise.resolve(Response.json({error:{message:'unexpected synthetic route'}},{status:404}));
}

type SyntheticVault={
  binding:StudentMetaAdsBinding;
  status:()=>Promise<{configured:true;state:'READ_ONLY';activeBrainVerified:true}>;
  readConfiguration:()=>Promise<{state:'READ_ONLY';connectionId:string;referenceId:string;credentialRevision:string;adAccountId:string;businessId:string;graphApiVersion:string;expectedCurrency:'MYR'}>;
  withToken:<T>(scope:unknown,use:(token:string)=>Promise<T>)=>Promise<T>;
  rotateCredential:()=>void;
  blockStatus:()=>{entered:Promise<void>;release:()=>void};
};

function syntheticVault(binding:StudentMetaAdsBinding):SyntheticVault{
  let credentialRevision='a'.repeat(64);
  let gate:Promise<void>|null=null,releaseGate:(()=>void)|null=null,enteredGate:(()=>void)|null=null;
  return {binding,async status(){enteredGate?.();if(gate)await gate;return {configured:true,state:'READ_ONLY',activeBrainVerified:true};},
    async readConfiguration(){return {state:'READ_ONLY',connectionId:'00000000-0000-4000-8000-000000000111',
      referenceId:'00000000-0000-4000-8000-000000000222',credentialRevision,adAccountId:'123456',businessId:'654321',
      graphApiVersion:'v23.0',expectedCurrency:'MYR'};},
    async withToken<T>(scope:unknown,use:(token:string)=>Promise<T>){
      const expected=(scope as {credentialRevision?:string}).credentialRevision;
      if(expected!==undefined&&expected!==credentialRevision)throw new Error('OWNER_META_ADS_ACCOUNT_INACCESSIBLE');
      return use('synthetic-token-not-a-real-secret');},
    rotateCredential(){credentialRevision=credentialRevision==='a'.repeat(64)?'b'.repeat(64):'c'.repeat(64);},
    blockStatus(){let enteredResolve!:()=>void;const entered=new Promise<void>(resolve=>{enteredResolve=resolve;});
      enteredGate=enteredResolve;gate=new Promise<void>(resolve=>{releaseGate=resolve;});
      return {entered,release:()=>{releaseGate?.();gate=null;enteredGate=null;releaseGate=null;}};}};
}

function settings(budget:string){return {action:'save-settings',confirmation:'SAVE ACCOUNT AD SETTINGS',adAccountId:'123456',
  destinationUrl:'https://student.example.test/landing',pixelId:'1001',pixelName:'Student Pixel',creativeZhId:'2001',
  creativeZhName:'Student ZH',creativeEnId:'2002',creativeEnName:'Student EN',ageMin:'25',ageMax:'55',gender:'ALL',
  formalDailyBudgetMyr:budget,accountHardCapMyr:'100',namingTemplate:'{date}_{location}_{language}_{conversion}_{object}',
  locations:'kl|Kuala Lumpur|3.139|101.6869|10',includedAudiences:'',excludedAudiences:'',forbiddenCopyTerms:'保证赚钱',
  advertiserIdentityId:'910000000000001',payerIdentityId:'910000000000001'};}

function runtimeFixture(database:Awaited<ReturnType<typeof createTestDatabase>>,root:string,fetchImpl:typeof fetch=graphFetch as typeof fetch){
  const vaults=new Map<string,SyntheticVault>();
  const input={database,root,publicOrigin:ORIGIN,ownerActor:'student-workspace-owner',fetchImpl,
    encryptedReadManager:async()=>{const binding=await currentStudentMetaAdsBinding(database);assert.ok(binding);
      let vault=vaults.get(binding.activeVersionId);if(!vault){vault=syntheticVault(binding);vaults.set(binding.activeVersionId,vault);}
      return {vault} as never;}};
  const registry=new StudentMetaAdsWriteRuntimeRegistry(input);
  return {vaults,registry,route:studentMetaAdsWriteHttp({...input,runtimeRegistry:registry})};
}

test('Student HTTP shares managers so Emergency OFF wins a concurrent enable and settings revisions serialize',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-shared-'));
  try{
    await activateSyntheticPortableCompanyBrain(database,randomUUID());
    const fixture=runtimeFixture(database,root),runtime=await fixture.registry.runtimeForCurrentBinding();assert.ok(runtime);
    assert.strictEqual((await fixture.registry.runtimeForCurrentBinding())!.controlled,runtime.controlled);
    assert.strictEqual((await fixture.registry.runtimeForCurrentBinding())!.u4b,runtime.u4b);

    await runtime.controlled.configure({maximumDailyMyr:'10.00',maximumWritesPerDay:6},'CONFIGURE META ADS CONTROLLED WRITE');
    await runtime.controlled.verifyAdsManagementPermission();
    const vault=fixture.vaults.get(runtime.binding.activeVersionId)!;const gate=vault.blockStatus();
    const enabling=responseCapture();const enable=fixture.route(post({action:'enable',confirmation:'ENABLE PAUSED META ADS WRITE'}),
      enabling.response,new URL(`${ORIGIN}/owner/meta-ads-write`));
    await gate.entered;
    const stopping=responseCapture();await fixture.route(post({action:'emergency-off'}),stopping.response,
      new URL(`${ORIGIN}/owner/meta-ads-write`));
    gate.release();await enable;
    assert.match(stopping.result().headers.location??'',/OWNER_META_WRITE_EMERGENCY_OFF/);
    assert.match(enabling.result().headers.location??'',/OWNER_META_WRITE_EMERGENCY_OFF_WON_RACE/);
    const stopped=await runtime.controlled.status();assert.equal(stopped.mode,'OFF');assert.equal(stopped.emergencyOff,true);

    const first=responseCapture(),second=responseCapture();
    await Promise.all([
      fixture.route(post(settings('10')),first.response,new URL(`${ORIGIN}/owner/meta-ads-settings`)),
      fixture.route(post(settings('11')),second.response,new URL(`${ORIGIN}/owner/meta-ads-settings`)),
    ]);
    assert.match(first.result().headers.location??'',/U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED/);
    assert.match(second.result().headers.location??'',/U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED/);
    assert.equal((await runtime.u4b.currentSettings()).revision,2);
    assert.deepEqual((await readdir(join(runtime.u4b.root,'settings','revisions'))).sort(),['00000001.json','00000002.json']);
  }finally{await database.close();await rm(root,{recursive:true,force:true});}
});

test('Student HTTP serializes Configure and Enable so saved limits remain OFF',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-configure-race-'));
  try{
    await activateSyntheticPortableCompanyBrain(database,randomUUID());
    const fixture=runtimeFixture(database,root),runtime=await fixture.registry.runtimeForCurrentBinding();assert.ok(runtime);
    await runtime.controlled.configure({maximumDailyMyr:'10.00',maximumWritesPerDay:6},'CONFIGURE META ADS CONTROLLED WRITE');
    await runtime.controlled.verifyAdsManagementPermission();
    const vault=fixture.vaults.get(runtime.binding.activeVersionId)!;const gate=vault.blockStatus();
    const enabling=responseCapture();const enable=fixture.route(post({action:'enable',confirmation:'ENABLE PAUSED META ADS WRITE'}),
      enabling.response,new URL(`${ORIGIN}/owner/meta-ads-write`));
    await gate.entered;
    const configuring=responseCapture();await fixture.route(post({action:'configure',maximumDailyMyr:'25.00',
      maximumWritesPerDay:'6',confirmation:'CONFIGURE META ADS CONTROLLED WRITE'}),configuring.response,
      new URL(`${ORIGIN}/owner/meta-ads-write`));
    gate.release();await enable;
    assert.match(configuring.result().headers.location??'',/OWNER_META_WRITE_CONFIGURED_OFF/);
    assert.match(enabling.result().headers.location??'',/OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_ENABLE/);
    const status=await runtime.controlled.status();assert.equal(status.mode,'OFF');assert.equal(status.emergencyOff,true);
    assert.equal(status.maximumDailyMyr,'25.00');
  }finally{await database.close();await rm(root,{recursive:true,force:true});}
});

test('Student HTTP serializes Verify and Enable so the later permission commit returns control to OFF',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-verify-race-'));
  let block=false,enteredResolve!:()=>void,releaseResolve!:()=>void;
  const entered=new Promise<void>(resolve=>{enteredResolve=resolve;});
  const released=new Promise<void>(resolve=>{releaseResolve=resolve;});
  const fetchImpl=(async(input:URL|string|Request)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    if(block&&url.pathname.endsWith('/me/permissions')){enteredResolve();await released;}
    return graphFetch(input);
  }) as typeof fetch;
  try{
    await activateSyntheticPortableCompanyBrain(database,randomUUID());
    const fixture=runtimeFixture(database,root,fetchImpl),runtime=await fixture.registry.runtimeForCurrentBinding();assert.ok(runtime);
    await runtime.controlled.configure({maximumDailyMyr:'10.00',maximumWritesPerDay:6},'CONFIGURE META ADS CONTROLLED WRITE');
    await runtime.controlled.verifyAdsManagementPermission();
    block=true;
    const verifying=responseCapture();const verify=fixture.route(post({action:'verify'}),verifying.response,
      new URL(`${ORIGIN}/owner/meta-ads-write`));
    await entered;
    const enabling=responseCapture();await fixture.route(post({action:'enable',confirmation:'ENABLE PAUSED META ADS WRITE'}),
      enabling.response,new URL(`${ORIGIN}/owner/meta-ads-write`));
    assert.match(enabling.result().headers.location??'',/OWNER_META_WRITE_CONTROLLED_ENABLED/);
    releaseResolve();await verify;
    assert.match(verifying.result().headers.location??'',/OWNER_META_WRITE_PERMISSION_VERIFIED_OFF/);
    const status=await runtime.controlled.status();assert.equal(status.mode,'OFF');assert.equal(status.emergencyOff,true);
  }finally{releaseResolve?.();await database.close();await rm(root,{recursive:true,force:true});}
});

test('Student HTTP invalidates ads_management proof when the same public IDs receive a new credential revision',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-credential-rotation-'));
  try{
    await activateSyntheticPortableCompanyBrain(database,randomUUID());
    const fixture=runtimeFixture(database,root),runtime=await fixture.registry.runtimeForCurrentBinding();assert.ok(runtime);
    await runtime.controlled.configure({maximumDailyMyr:'10.00',maximumWritesPerDay:6},'CONFIGURE META ADS CONTROLLED WRITE');
    await runtime.controlled.verifyAdsManagementPermission();
    fixture.vaults.get(runtime.binding.activeVersionId)!.rotateCredential();
    const enabling=responseCapture();await fixture.route(post({action:'enable',confirmation:'ENABLE PAUSED META ADS WRITE'}),
      enabling.response,new URL(`${ORIGIN}/owner/meta-ads-write`));
    assert.match(enabling.result().headers.location??'',/OWNER_META_WRITE_CREDENTIAL_REVISION_CHANGED/);
    const status=await runtime.controlled.status();assert.equal(status.mode,'OFF');assert.equal(status.emergencyOff,true);
    assert.equal(status.writeCapability,false);assert.equal(status.permissionVerifiedAt,null);
  }finally{await database.close();await rm(root,{recursive:true,force:true});}
});

test('Student HTTP refuses to commit ads_management proof when credentials rotate during provider verification',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-verify-credential-race-'));
  let enteredResolve!:()=>void,releaseResolve!:()=>void;
  const entered=new Promise<void>(resolve=>{enteredResolve=resolve;});
  const released=new Promise<void>(resolve=>{releaseResolve=resolve;});
  let block=true;
  const fetchImpl=(async(input:URL|string|Request)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    if(block&&url.pathname.endsWith('/me/permissions')){enteredResolve();await released;}
    return graphFetch(input);
  }) as typeof fetch;
  try{
    await activateSyntheticPortableCompanyBrain(database,randomUUID());
    const fixture=runtimeFixture(database,root,fetchImpl),runtime=await fixture.registry.runtimeForCurrentBinding();assert.ok(runtime);
    await runtime.controlled.configure({maximumDailyMyr:'10.00',maximumWritesPerDay:6},'CONFIGURE META ADS CONTROLLED WRITE');
    const verifying=responseCapture();const verify=fixture.route(post({action:'verify'}),verifying.response,
      new URL(`${ORIGIN}/owner/meta-ads-write`));
    await entered;fixture.vaults.get(runtime.binding.activeVersionId)!.rotateCredential();block=false;releaseResolve();await verify;
    assert.match(verifying.result().headers.location??'',/OWNER_META_WRITE_CONNECTION_CHANGED_BEFORE_PERMISSION_COMMIT/);
    const status=await runtime.controlled.status();assert.equal(status.mode,'OFF');assert.equal(status.emergencyOff,true);
    assert.equal(status.writeCapability,false);assert.equal(status.permissionVerifiedAt,null);
  }finally{releaseResolve?.();await database.close();await rm(root,{recursive:true,force:true});}
});

test('Student HTTP disables legacy P27 stage and rejects a legacy pending proposal approval',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-bypass-'));
  try{
    await activateSyntheticPortableCompanyBrain(database,randomUUID());
    const fixture=runtimeFixture(database,root),runtime=await fixture.registry.runtimeForCurrentBinding();assert.ok(runtime);
    const page=responseCapture();await fixture.route({method:'GET',headers:{}} as never,page.response,new URL(`${ORIGIN}/owner/meta-ads-write`));
    assert.doesNotMatch(page.result().body,/Stage from approved Ads Specialist work/);
    assert.match(page.result().body,/Legacy handwritten P27 staging is disabled/);
    const stage=responseCapture();await fixture.route(post({action:'stage',stageAction:'CAMPAIGN_CREATE'}),stage.response,
      new URL(`${ORIGIN}/owner/meta-ads-write`));
    assert.match(stage.result().headers.location??'',/OWNER_META_U4B_LEGACY_STAGE_PROHIBITED/);

    const proposalId='11111111-1111-4111-8111-111111111111';
    const request={executionAuthorization:{idempotencyKey:'legacy-p27-bypass-attempt'}};
    const record={version:1,proposalId,requestSha256:createHash('sha256').update(canonicalJson(request)).digest('hex'),
      request,immutableSummary:{source:'legacy'},stagedAt:'2026-10-31T00:00:00.000Z'};
    const directory=join(runtime.root,'proposals',proposalId);await mkdir(directory,{recursive:true});
    await writeFile(join(directory,'proposal.json'),`${canonicalJson(record)}\n`,'utf8');
    const approve=responseCapture();await fixture.route(post({action:'approve',proposalId,
      confirmation:`APPROVE PAUSED META WRITE ${proposalId}`}),approve.response,new URL(`${ORIGIN}/owner/meta-ads-write`));
    assert.match(approve.result().headers.location??'',/OWNER_META_U4B_LEGACY_PROPOSAL_PROHIBITED/);
  }finally{await database.close();await rm(root,{recursive:true,force:true});}
});

// v2.3.3 M1: the write partition belongs to the Workspace and Company. The same Company keeps it across Brain
// versions; another Company always gets its own partition and inherits nothing.
const partitionKey=(binding:StudentMetaAdsBinding)=>createHash('sha256').update(canonicalJson({version:1,
  workspaceId:binding.workspaceId,companyId:binding.companyId,activeVersionId:binding.activeVersionId})).digest('hex');
const companyPointer=(root:string,binding:StudentMetaAdsBinding)=>join(root,'companies',createHash('sha256')
  .update(canonicalJson({version:1,workspaceId:binding.workspaceId,companyId:binding.companyId})).digest('hex')+'.json');

test('M1 the same Company keeps one private partition, settings, budget and Enable across Brain versions',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-binding-'));
  try{
    const companyId=randomUUID();
    await activateSyntheticPortableCompanyBrain(database,companyId);
    const initial=await currentStudentMetaAdsBinding(database);assert.ok(initial);
    const fixture=runtimeFixture(database,root),first=await fixture.registry.runtimeForCurrentBinding();assert.ok(first);
    await first.controlled.configure({maximumDailyMyr:'9.00',maximumWritesPerDay:6},'CONFIGURE META ADS CONTROLLED WRITE');
    await first.controlled.verifyAdsManagementPermission();
    await first.controlled.enable('ENABLE PAUSED META ADS WRITE');
    assert.equal((await first.controlled.status()).writeCapability,true);
    await activateSyntheticPortableCompanyBrain(database,companyId,{revision:'2',packageId:randomUUID()});
    const next=await currentStudentMetaAdsBinding(database);assert.ok(next);assert.notEqual(next.activeVersionId,initial.activeVersionId);
    const second=await fixture.registry.runtimeForCurrentBinding();assert.ok(second);
    assert.equal(second.key,first.key);assert.equal(second.root,first.root);assert.strictEqual(second.controlled,first.controlled);
    const status=await second.controlled.status();
    assert.equal(status.maximumDailyMyr,'9.00');assert.equal(status.writeCapability,true,'Enable and ads_management proof are kept');
    assert.equal(second.root,join(root,'bindings',partitionKey(initial)));
    assert.equal(await stat(join(root,'bindings',partitionKey(next))).then(()=>true,()=>false),false,'no partition per Brain version');
    const stored=JSON.parse(await readFile(join(second.root,'binding.json'),'utf8')) as Record<string,unknown>;
    assert.deepEqual(stored,{version:1,workspaceId:initial.workspaceId,companyId:initial.companyId,activeVersionId:initial.activeVersionId},
      'binding.json format unchanged');
    assert.deepEqual(JSON.parse(await readFile(companyPointer(root,next),'utf8')),{version:1,workspaceId:next.workspaceId,
      companyId:next.companyId,anchorVersionId:initial.activeVersionId});
    // Emergency OFF still wins at once.
    await second.controlled.emergencyOff();assert.equal((await first.controlled.status()).writeCapability,false);
  }finally{await database.close();await rm(root,{recursive:true,force:true});}
});

test('M1 another Company inherits nothing and never reaches the first Company partition',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-binding-'));
  let otherDatabase:Awaited<ReturnType<typeof createTestDatabase>>|null=null;
  try{
    const companyId=randomUUID(),otherCompanyId=randomUUID();
    await activateSyntheticPortableCompanyBrain(database,companyId);
    const fixture=runtimeFixture(database,root),first=await fixture.registry.runtimeForCurrentBinding();assert.ok(first);
    await first.controlled.configure({maximumDailyMyr:'9.00',maximumWritesPerDay:6},'CONFIGURE META ADS CONTROLLED WRITE');
    await first.controlled.verifyAdsManagementPermission();
    await first.controlled.enable('ENABLE PAUSED META ADS WRITE');
    const saved=responseCapture();await fixture.route(post(settings('20')),saved.response,new URL(`${ORIGIN}/owner/meta-ads-settings`));
    assert.match(saved.result().headers.location??'',/U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED/);
    assert.equal((await first.u4b.status()).state,'CONFIGURED');
    // One Student master holds one Company only (COMPANY_ID_CONFLICT), so another Company of the same Workspace
    // comes with another database on the same private files.
    otherDatabase=await createTestDatabase();
    await otherDatabase.query('UPDATE meta_workspaces SET id=$1 WHERE deployment_default=true',[first.binding.workspaceId]);
    await activateSyntheticPortableCompanyBrain(otherDatabase,otherCompanyId,{packageId:randomUUID(),businessName:'Other Synthetic Company'});
    const otherFixture=runtimeFixture(otherDatabase,root),other=await otherFixture.registry.runtimeForCurrentBinding();assert.ok(other);
    assert.equal(other.binding.workspaceId,first.binding.workspaceId);assert.equal(other.binding.companyId,otherCompanyId);
    assert.notEqual(other.key,first.key);assert.notEqual(other.root,first.root);
    const status=await other.controlled.status();
    assert.equal(status.maximumDailyMyr,'10.00');assert.equal(status.writeCapability,false);
    assert.equal((await other.u4b.status()).state,'NOT_CONFIGURED');
    assert.deepEqual(await other.u4b.draftSets(),[]);
    assert.deepEqual(await readdir(join(other.root,'proposals')).catch(()=>[]),[]);
    assert.equal(await otherFixture.registry.controlledWriteState(),'NOT_CONFIGURED');
    // The first Company's partition Vault gives nothing while another Company is current.
    const crossed=new StudentCompanyPartitionVault(otherDatabase,first.binding,async now=>syntheticVault(now) as never);
    assert.deepEqual(await crossed.status(),{configured:false,state:'OFF',activeBrainVerified:false});
    await assert.rejects(crossed.readConfiguration(),/OWNER_META_ADS_VAULT_NOT_CONFIGURED/);
    await assert.rejects(crossed.withToken({workspaceId:first.binding.workspaceId} as never,async()=>'never'),/OWNER_META_ADS_ACCOUNT_INACCESSIBLE/);
  }finally{await database.close();await otherDatabase?.close();await rm(root,{recursive:true,force:true});}
});

test('M1 an installed Student adopts the partition of the current Brain; earlier Brain partitions are left untouched',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-binding-'));
  try{
    const companyId=randomUUID();
    await activateSyntheticPortableCompanyBrain(database,companyId);
    const earlier=await currentStudentMetaAdsBinding(database);assert.ok(earlier);
    await activateSyntheticPortableCompanyBrain(database,companyId,{revision:'2',packageId:randomUUID()});
    const current=await currentStudentMetaAdsBinding(database);assert.ok(current);
    // v2.3.2 layout: one partition per Brain version, no company pointer.
    for(const binding of [earlier,current]){
      const partition=join(root,'bindings',partitionKey(binding));await mkdir(partition,{recursive:true});
      await writeFile(join(partition,'binding.json'),`${canonicalJson({version:1,workspaceId:binding.workspaceId,
        companyId:binding.companyId,activeVersionId:binding.activeVersionId})}\n`,'utf8');
    }
    const earlierFiles=await readdir(join(root,'bindings',partitionKey(earlier)));
    const fixture=runtimeFixture(database,root),runtime=await fixture.registry.runtimeForCurrentBinding();assert.ok(runtime);
    assert.equal(runtime.root,join(root,'bindings',partitionKey(current)));
    assert.equal(JSON.parse(await readFile(companyPointer(root,current),'utf8')).anchorVersionId,current.activeVersionId);
    assert.deepEqual(await readdir(join(root,'bindings',partitionKey(earlier))),earlierFiles,'earlier partition untouched');
  }finally{await database.close();await rm(root,{recursive:true,force:true});}
});

test('M1 MEDIUM a linked Company pointer is refused before any chmod and left untouched; a valid existing pointer is reused',async()=>{
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-binding-'));
  try{
    await activateSyntheticPortableCompanyBrain(database,randomUUID());
    const binding=await currentStudentMetaAdsBinding(database);assert.ok(binding);
    const pointer=companyPointer(root,binding),fixture=runtimeFixture(database,root);
    const content=`${canonicalJson({version:1,workspaceId:binding.workspaceId,companyId:binding.companyId,anchorVersionId:binding.activeVersionId})}\n`;
    await mkdir(join(root,'companies'),{recursive:true});
    const outside=join(root,'outside.json');await writeFile(outside,content,{mode:0o644});
    const outsideMode=(await stat(outside)).mode&0o777;
    // A hard link (two names, one file) is refused; the linked file keeps its content and mode.
    await link(outside,pointer);
    await assert.rejects(fixture.registry.runtimeForCurrentBinding(),/STUDENT_META_WRITE_COMPANY_POINTER_INVALID/);
    assert.equal(await readFile(outside,'utf8'),content);
    assert.equal((await stat(outside)).mode&0o777,outsideMode,'no chmod on a refused pointer');
    await rm(pointer);
    // A symbolic link is refused the same way (when this system lets the test create one).
    if(await symlink(outside,pointer).then(()=>true,()=>false)){
      await assert.rejects(fixture.registry.runtimeForCurrentBinding(),/STUDENT_META_WRITE_COMPANY_POINTER_INVALID/);
      assert.equal((await stat(outside)).mode&0o777,outsideMode,'no chmod through a symbolic link');
      await rm(pointer);
    }
    // A pointer naming another Company is refused.
    await writeFile(pointer,content.replace(binding.companyId,randomUUID()),'utf8');
    await assert.rejects(fixture.registry.runtimeForCurrentBinding(),/STUDENT_META_WRITE_COMPANY_POINTER_INVALID/);
    await rm(pointer);
    assert.deepEqual(await readdir(join(root,'bindings')).catch(()=>[]),[],'no partition opened through a refused pointer');
    // A valid pointer that already exists (as after a concurrent first open) is reused as written.
    await writeFile(pointer,content,'utf8');
    const runtime=await fixture.registry.runtimeForCurrentBinding();assert.ok(runtime);
    assert.equal(runtime.root,join(root,'bindings',partitionKey(binding)));
    assert.equal(await readFile(pointer,'utf8'),content);
  }finally{await database.close();await rm(root,{recursive:true,force:true});}
});
