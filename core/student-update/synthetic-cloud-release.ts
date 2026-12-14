import {readFile,writeFile,lstat,readdir,mkdir,rename} from 'node:fs/promises';
import {join,relative,resolve} from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import type {SqlExecutor} from '../../database/database.js';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';
import {verifyReleaseAuthority} from './release-authority.js';
import {lifecycleUpgradePlan,type OfficialRelease} from './release-lifecycle.js';
import {backupSyntheticInstallation,restoreSyntheticInstallation,inspectReleaseCore} from './installation-integrity.js';
import {assertSyntheticIdentityScope,ownedPath,noLinks,disjointSyntheticPaths,exclusiveSyntheticOperation,writeDurableJson} from './synthetic-scope.js';
import {inspectCloudExtensionLayout,cloudVolumeBindingSha256,type CloudVolumeBinding} from './cloud-extension-layout.js';
import {verifyCloudStartupSchema} from './cloud-startup-schema.js';
import {captureSyntheticCloudRestart,verifySyntheticCloudRestart} from './cloud-synthetic-restart.js';
import type {CloudWriterRegistry} from './cloud-writer-registry.js';
import {isStudentOwnedPath} from './upgrade-preflight.js';
const hash=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex');
const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';
type Signed={release:OfficialRelease;signature:string};
type Trust=Omit<Parameters<typeof verifyReleaseAuthority>[0],'release'|'signature'|'trustedPolicyFloor'|'trustedVersionFloor'>;
type Table={name:string;columns:string[];sha256:string};
type Input={workspace:string;coreRoot:string;volumeRoot:string;syntheticProfile:string;binding:CloudVolumeBinding;registry:CloudWriterRegistry;installed:Signed;catalog:Signed[];targetId:string;payload:ReadonlyMap<string,Uint8Array>;authority:Trust;checkpoint?:(phase:'CORE_RETIRED'|'CORE_SWITCHED'|'VOLUME_RETIRED'|'VOLUME_SWITCHED'|'RESTART_CAPTURED'|'DATA_VERIFIED'|'FLOOR_ADVANCED')=>Promise<void>};
async function files(root:string,exclude:readonly string[]=[],prefix=''):Promise<{path:string;sha256:string}[]>{
 await noLinks(root);const out=[];
 for(const name of (await readdir(join(root,prefix))).sort()){
  const path=prefix?prefix+'/'+name:name;if(exclude.includes(path))continue;const full=join(root,path);await noLinks(full);const s=await lstat(full);
  if(s.isDirectory())out.push(...await files(root,exclude,path));else if(s.isFile())out.push({path,sha256:hash(await readFile(full))});else throw Error('CLOUD_RELEASE_SPECIAL_FILE');
 }return out;
}
async function directories(root:string,prefix=''):Promise<string[]>{const out:string[]=[];for(const name of(await readdir(join(root,prefix))).sort()){const path=prefix?prefix+'/'+name:name,full=join(root,path);await noLinks(full);if((await lstat(full)).isDirectory()){out.push(path);out.push(...await directories(root,path));}}return out;}
async function tableHash(db:SqlExecutor,name:string,columns:string[]){return hash(JSON.stringify((await db.query(`SELECT row_to_json(t)::text AS row FROM (SELECT ${columns.map(quote).join(',')} FROM ${quote(name)}) t ORDER BY row_to_json(t)::text`)).rows));}
async function tables(db:SqlExecutor,includeMigrations=false):Promise<Table[]>{
 const out=[];for(const {table_name:name} of (await db.query<{table_name:string}>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' "+(includeMigrations?'':"AND table_name<>'schema_migrations' ")+"ORDER BY table_name")).rows){
  const columns=(await db.query<{column_name:string}>('SELECT column_name FROM information_schema.columns WHERE table_schema=\'public\' AND table_name=$1 ORDER BY ordinal_position',[name])).rows.map(r=>r.column_name);out.push({name,columns,sha256:await tableHash(db,name,columns)});
 }return out;
}
async function verifyTables(db:SqlExecutor,expected:Table[]){for(const t of expected)if(await tableHash(db,t.name,t.columns)!==t.sha256)throw Error('CLOUD_RELEASE_STUDENT_DATA_CHANGED');}
async function closed(input:Input){
 const scope=await assertSyntheticIdentityScope(input.workspace,input.syntheticProfile),volume=ownedPath(scope.workspace,input.volumeRoot);ownedPath(scope.workspace,input.coreRoot);disjointSyntheticPaths([input.coreRoot,volume]);
 if(resolve(input.syntheticProfile)!==join(volume,'license')||resolve(input.registry.fence.directory)!==join(volume,'upgrade-control')||input.registry.fence.bindingSha256!==cloudVolumeBindingSha256(input.binding))throw Error('CLOUD_RELEASE_SCOPE_CONFLICT');
 for(const root of [input.coreRoot,volume]){await noLinks(root);const m=JSON.parse(await readFile(join(root,'.nexrep-synthetic-fixture.json'),'utf8'));if(m.syntheticOnly!==true||m.fixtureId!==scope.fixtureId||m.writerStopped!==true)throw Error('CLOUD_RELEASE_SYNTHETIC_ONLY');}
 await inspectCloudExtensionLayout(volume,input.binding);input.registry.fence.license.assertReady();
 const ticket=await input.registry.currentMaintenanceTicket(),receipt=await input.registry.waitAllClosed(ticket);return {scope,ticket,receipt};
}
/** Test-only full chain for a CLOSED, explicitly synthetic external Volume.
 * Persistent production coordinator remains denied. No production trust key,
 * startup migration, deployment, plugin execution or License activation here.
 * Both roots are switched by rename; failures restore exact sealed trees.
 * Abrupt interruption stays fenced and requires review of the durable journal. */
export async function executeSyntheticCloudRelease(input:Input){
 try{await lstat(join(input.workspace,'.cloud-release-recovery.lock'));throw Error('CLOUD_EXPLICIT_RECOVERY_IN_PROGRESS');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 const verified=await closed(input);
 return exclusiveSyntheticOperation(input.workspace,'cloud-release',async()=>{
  const trustPath=join(input.workspace,'.synthetic-release-floor.json');await noLinks(trustPath);const trustBytes=await readFile(trustPath),floor=JSON.parse(trustBytes.toString());
  if(floor.syntheticOnly!==true||floor.fixtureId!==verified.scope.fixtureId||floor.rootSpkiSha256!==input.authority.root.spkiSha256)throw Error('CLOUD_RELEASE_TRUST_FLOOR_INVALID');
  const authenticate=(s:Signed)=>verifyReleaseAuthority({...input.authority,...s,trustedPolicyFloor:floor.policySequence,trustedVersionFloor:floor.version});
  authenticate(input.installed);for(const s of input.catalog)authenticate(s);
  const target=input.catalog.find(s=>s.release.releaseId===input.targetId);if(!target)throw Error('UPGRADE_TARGET_NOT_IN_CATALOG');
  const old=input.installed.release.migrationDigests??[],next=target.release.migrationDigests??[];
  const local=await inspectReleaseCore(input.coreRoot,[...new Set([...input.installed.release.files,...target.release.files].map(f=>f.path))]);
  const plan=lifecycleUpgradePlan({installed:input.installed.release,target:target.release,catalog:input.catalog.map(x=>x.release),local,platform:'railway',appliedMigrations:old,targetMigrations:next});
  if(plan.blockers.some(b=>b!=='MIGRATION_REVIEW_REQUIRED'))throw Error('UPGRADE_CONFLICT_BLOCKED');
  // No payload path is permitted to name a Volume/identity/student domain.
  for(const f of target.release.files){if(isStudentOwnedPath(f.path)||/^(?:license|private-config|assets|usage|tmp|upgrade-control)(?:\/|$)/.test(f.path))throw Error('RELEASE_CONTAINS_STUDENT_DATA');const b=input.payload.get(f.path);if(!b||hash(b)!==f.sha256)throw Error('RELEASE_PAYLOAD_INTEGRITY_FAILED');}
  const sql=new Map<string,string>();for(const m of next){const p=`database/migrations/${m.id}.up.sql`,b=input.payload.get(p);if(!b||hash(b)!==m.sha256||target.release.files.find(f=>f.path===p)?.sha256!==m.sha256)throw Error('SIGNED_SQL_SOURCE_MISMATCH');sql.set(m.id,Buffer.from(b).toString());}
  if(JSON.stringify(input.installed.release.migrations)!==JSON.stringify(old.map(m=>m.id))||JSON.stringify(target.release.migrations)!==JSON.stringify(next.map(m=>m.id)))throw Error('SIGNED_SQL_INVENTORY_REQUIRED');
  const db=await PGliteDatabase.persistent(join(input.volumeRoot,'database'));let before:Table[];
  try{const ids=(await db.query<{id:string}>('SELECT id FROM nexrep_synthetic_cloud_scope')).rows;if(ids.length!==1||ids[0]?.id!==verified.scope.fixtureId)throw Error('SYNTHETIC_DATABASE_ATTESTATION_REQUIRED');await verifyCloudStartupSchema(db,old.map(m=>({id:m.id,sql:sql.get(m.id)!})));before=await db.transaction(async tx=>{await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');return tables(tx);});}finally{await db.close();}
  const id=randomUUID(),coreBackup=join(input.workspace,'cloud-core-backup-'+id),volumeBackup=join(input.workspace,'cloud-volume-backup-'+id),proof=join(input.workspace,'cloud-volume-restore-proof-'+id),coreStage=join(input.workspace,'cloud-core-stage-'+id),volumeStage=join(input.workspace,'cloud-volume-stage-'+id);
  const protectedBefore=await files(input.volumeRoot,['database','tmp','upgrade-control']),coreBefore=await files(input.coreRoot);
  await backupSyntheticInstallation(input.coreRoot,coreBackup);await backupSyntheticInstallation(input.volumeRoot,volumeBackup);
  await restoreSyntheticInstallation(volumeBackup,proof);const proofDb=await PGliteDatabase.persistent(join(proof,'database'));try{await verifyTables(proofDb,before);await verifyCloudStartupSchema(proofDb,old.map(m=>({id:m.id,sql:sql.get(m.id)!})));}finally{await proofDb.close();}
  if(JSON.stringify(await files(proof,['database','tmp','upgrade-control']))!==JSON.stringify(protectedBefore))throw Error('CLOUD_RELEASE_BACKUP_PROTECTION_FAILED');
  await restoreSyntheticInstallation(coreBackup,coreStage);await restoreSyntheticInstallation(volumeBackup,volumeStage);
  for(const change of plan.files)if(change.action==='ADD'||change.action==='REPLACE'){const p=ownedPath(coreStage,join(coreStage,change.path));await mkdir(resolve(p,'..'),{recursive:true});await writeFile(p,input.payload.get(change.path)!,{flag:change.action==='ADD'?'wx':'w'});}
  const stagedDb=await PGliteDatabase.persistent(join(volumeStage,'database'));let stageTableProof:Table[]=[];
  try{
   for(const migration of plan.migrationPlan){await stagedDb.transaction(async tx=>{await tx.exec(sql.get(migration.id)!);await tx.query('INSERT INTO schema_migrations(version,checksum_sha256) VALUES($1,$2)',[migration.id,migration.sha256]);});await verifyTables(stagedDb,before);}
   await verifyCloudStartupSchema(stagedDb,next.map(m=>({id:m.id,sql:sql.get(m.id)!})));await verifyTables(stagedDb,before);stageTableProof=await tables(stagedDb,true);
  }finally{await stagedDb.close();}
  for(const f of target.release.files)if(hash(await readFile(join(coreStage,f.path)))!==f.sha256)throw Error('CLOUD_RELEASE_CORE_CHANGED');
  if(JSON.stringify(await files(volumeStage,['database','tmp','upgrade-control']))!==JSON.stringify(protectedBefore))throw Error('CLOUD_RELEASE_STUDENT_FILES_CHANGED');
  // Preserve unknown Core-side custom files too; no deletion/removal is allowed.
  for(const f of coreBefore.filter(f=>!target.release.files.some(t=>t.path===f.path)))if(hash(await readFile(join(coreStage,f.path)))!==f.sha256)throw Error('CLOUD_RELEASE_CUSTOM_CORE_CHANGED');
  const current=await closed(input);if(current.receipt.stateSha256!==verified.receipt.stateSha256||hash(await readFile(trustPath))!==hash(trustBytes)||JSON.stringify(await files(input.coreRoot))!==JSON.stringify(coreBefore)||JSON.stringify(await files(input.volumeRoot,['database','tmp','upgrade-control']))!==JSON.stringify(protectedBefore))throw Error('CLOUD_RELEASE_SOURCE_CHANGED');
  const originalVolume=await files(input.volumeRoot),stageCore=await files(coreStage),stageVolume=await files(volumeStage);
  const coreRetired=join(input.workspace,'cloud-core-retired-'+id),volumeRetired=join(input.workspace,'cloud-volume-retired-'+id),journal=join(input.workspace,'synthetic-cloud-release-'+id+'.json');
  const nextFloor={...floor,policySequence:input.authority.policy.sequence,version:target.release.version};
  const receipt={kind:'SYNTHETIC_SIGNED_CLOUD_RELEASE_V1',recoveryFormat:3,syntheticOnly:true,fixtureId:verified.scope.fixtureId,ownerPid:process.pid,nonce:id,binding:input.binding,writerInventory:[...input.registry.inventory],closureSha256:verified.receipt.stateSha256,trustFloorBeforeSha256:hash(trustBytes),trustFloorAfterSha256:hash(JSON.stringify(nextFloor)),stageTableProof,coreBackup,volumeBackup,coreBackupManifestSha256:hash(await readFile(join(coreBackup,'.synthetic-backup-manifest.json'))),phase:'PREPARED',coreRoot:input.coreRoot,volumeRoot:input.volumeRoot,coreStage,volumeStage,coreRetired,volumeRetired,targetId:target.release.releaseId,backupManifestSha256:hash(await readFile(join(volumeBackup,'.synthetic-backup-manifest.json'))),coreBefore,originalVolume,stageCore,stageVolume,coreBeforeDirectories:await directories(input.coreRoot),volumeBeforeDirectories:await directories(input.volumeRoot),stageCoreDirectories:await directories(coreStage),stageVolumeDirectories:await directories(volumeStage),restartReceipt:null as {path:string;sha256:string}|null};await writeDurableJson(journal,receipt);
  let coreMoved=false,volumeMoved=false,coreInstalled=false,volumeInstalled=false;
  try{
   await rename(input.coreRoot,coreRetired);coreMoved=true;await input.checkpoint?.('CORE_RETIRED');await rename(coreStage,input.coreRoot);coreInstalled=true;receipt.phase='CORE_SWITCHED';await writeDurableJson(journal,receipt);await input.checkpoint?.('CORE_SWITCHED');
   await rename(input.volumeRoot,volumeRetired);volumeMoved=true;await input.checkpoint?.('VOLUME_RETIRED');await rename(volumeStage,input.volumeRoot);volumeInstalled=true;receipt.phase='VOLUME_SWITCHED';await writeDurableJson(journal,receipt);await input.checkpoint?.('VOLUME_SWITCHED');
   if(JSON.stringify(await files(input.coreRoot))!==JSON.stringify(stageCore)||JSON.stringify(await files(input.volumeRoot))!==JSON.stringify(stageVolume))throw Error('CLOUD_RELEASE_POST_SWITCH_CHANGED');
   // A verified clean restart permit is issued only after signed migration and
   // protected-data checks. Explicit resume remains a separate caller action.
   const restartInput={workspace:input.workspace,volumeRoot:input.volumeRoot,syntheticProfile:input.syntheticProfile,binding:input.binding,registry:input.registry,migrations:next.map(m=>({id:m.id,sql:sql.get(m.id)!}))};
   const restart=await captureSyntheticCloudRestart(restartInput);await input.checkpoint?.('RESTART_CAPTURED');const permit=await verifySyntheticCloudRestart({...restartInput,receiptPath:restart.path,receiptSha256:restart.sha256});
   receipt.stageVolume=await files(input.volumeRoot);receipt.stageVolumeDirectories=await directories(input.volumeRoot);receipt.restartReceipt=restart;receipt.phase='DATA_VERIFIED';await writeDurableJson(journal,receipt);await input.checkpoint?.('DATA_VERIFIED');
   // Floor is never downloaded from the payload and is advanced only after the
   // actual pair switch and independent data/identity verification.
   await writeDurableJson(trustPath,nextFloor);await input.checkpoint?.('FLOOR_ADVANCED');receipt.phase='COMMITTED';await writeDurableJson(journal,receipt);
   return {status:'OFFLINE_PASS' as const,permit,releasePath:plan.releasePath,migrations:plan.migrationPlan.map(m=>m.id),journal,coreBackup,volumeBackup,proof,licenseActivationCalls:0,productionCapable:false,backupVerified:true,restoreVerified:true};
  }catch(error){
   if(hash(await readFile(trustPath))!==hash(trustBytes))throw Error('CLOUD_RELEASE_ADVANCED_FLOOR_REQUIRES_ROLL_FORWARD');
   // Never roll old bytes over a post-switch write or altered retired tree.
   if(coreMoved&&JSON.stringify(await files(coreRetired))!==JSON.stringify(coreBefore)||volumeMoved&&JSON.stringify(await files(volumeRetired))!==JSON.stringify(originalVolume))throw Error('CLOUD_RELEASE_RETIRED_TREE_CHANGED_REVIEW_REQUIRED');
   if(volumeInstalled){if(JSON.stringify(await files(input.volumeRoot))!==JSON.stringify(stageVolume))throw Error('CLOUD_RELEASE_POST_SWITCH_WRITE_REVIEW_REQUIRED');await rename(input.volumeRoot,join(input.workspace,'cloud-volume-failed-'+id));}
   if(volumeMoved)await rename(volumeRetired,input.volumeRoot);
   if(coreInstalled){if(JSON.stringify(await files(input.coreRoot))!==JSON.stringify(stageCore))throw Error('CLOUD_RELEASE_POST_SWITCH_WRITE_REVIEW_REQUIRED');await rename(input.coreRoot,join(input.workspace,'cloud-core-failed-'+id));}
   if(coreMoved)await rename(coreRetired,input.coreRoot);
   receipt.phase='ROLLED_BACK';await writeDurableJson(journal,receipt);
   return {status:'ROLLED_BACK' as const,journal,coreBackup,volumeBackup,proof,licenseActivationCalls:0,productionCapable:false,backupVerified:true,restoreVerified:true,failureCode:error instanceof Error&&/^[A-Z_]+$/.test(error.message)?error.message:'SYNTHETIC_CLOUD_RELEASE_FAILURE'};
  }
 });
}
