import {readFile,readdir,lstat,rename} from 'node:fs/promises';import {join,resolve} from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {z} from 'zod';
import {syntheticWorkspace,assertSyntheticIdentityScope,ownedPath,noLinks,disjointSyntheticPaths,exclusiveSyntheticOperation,writeDurableJson} from './synthetic-scope.js';
import {PersistentCloudMaintenanceFence} from './persistent-cloud-fence.js';
import {CloudWriterRegistry} from './cloud-writer-registry.js';
import {cloudVolumeBindingSha256,inspectCloudExtensionLayout,type CloudVolumeBinding} from './cloud-extension-layout.js';
import type {CloudLicensePort} from './cloud-coordination.js';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';import {readCloudReleaseMigrations} from './cloud-startup-schema.js';import {verifySyntheticCloudRestart} from './cloud-synthetic-restart.js';
const hash=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
const Sha=z.string().regex(/^[a-f0-9]{64}$/),Entry=z.object({path:z.string().min(1).max(1024),sha256:Sha}).strict();
const Journal=z.object({kind:z.literal('SYNTHETIC_SIGNED_CLOUD_RELEASE_V1'),recoveryFormat:z.literal(2),syntheticOnly:z.literal(true),fixtureId:z.string().uuid(),ownerPid:z.number().int().positive(),nonce:z.string().uuid(),binding:z.object({projectId:z.string(),environmentId:z.string(),serviceId:z.string(),volumeId:z.string()}).strict(),writerInventory:z.array(z.string()).min(1).max(32),closureSha256:Sha,trustFloorBeforeSha256:Sha,coreBackup:z.string(),volumeBackup:z.string(),coreBackupManifestSha256:Sha,phase:z.enum(['PREPARED','CORE_SWITCHED','VOLUME_SWITCHED','COMMITTED','ROLLING_BACK','ROLLED_BACK']),coreRoot:z.string(),volumeRoot:z.string(),coreStage:z.string(),volumeStage:z.string(),coreRetired:z.string(),volumeRetired:z.string(),targetId:z.string(),backupManifestSha256:Sha,coreBefore:z.array(Entry).max(20000),originalVolume:z.array(Entry).max(20000),stageCore:z.array(Entry).max(20000),stageVolume:z.array(Entry).max(20000)}).strict();
const TableProof=z.object({name:z.string().min(1),columns:z.array(z.string()).min(1),sha256:Sha}).strict();
const CompleteJournal=Journal.extend({recoveryFormat:z.union([z.literal(2),z.literal(3)]),phase:z.enum(['PREPARED','CORE_SWITCHED','VOLUME_SWITCHED','DATA_VERIFIED','COMMITTED','ROLLING_BACK','ROLLED_BACK']),coreBeforeDirectories:z.array(z.string()).max(20000),volumeBeforeDirectories:z.array(z.string()).max(20000),stageCoreDirectories:z.array(z.string()).max(20000),stageVolumeDirectories:z.array(z.string()).max(20000),trustFloorAfterSha256:Sha.optional(),stageTableProof:z.array(TableProof).min(1).optional(),restartReceipt:z.object({path:z.string(),sha256:Sha}).strict().nullable().optional()}).strict();
type Inventory=z.infer<typeof Entry>[];
const canonical=(x:Inventory)=>JSON.stringify([...x].sort((a,b)=>a.path.localeCompare(b.path)));
async function tree(root:string,prefix=''):Promise<Inventory>{
 await noLinks(root);const out:Inventory=[];
 for(const name of (await readdir(join(root,prefix))).sort()){const path=prefix?prefix+'/'+name:name,full=join(root,path);await noLinks(full);const s=await lstat(full);if(s.isDirectory())out.push(...await tree(root,path));else if(s.isFile())out.push({path,sha256:hash(await readFile(full))});else throw Error('CLOUD_RECOVERY_SPECIAL_FILE');}return out;
}
async function directories(root:string,prefix=''):Promise<string[]>{const out:string[]=[];for(const name of(await readdir(join(root,prefix))).sort()){const path=prefix?prefix+'/'+name:name,full=join(root,path);await noLinks(full);if((await lstat(full)).isDirectory()){out.push(path);out.push(...await directories(root,path));}}return out;}
async function exists(p:string){try{await lstat(p);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
function dead(pid:number){try{process.kill(pid,0);}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')return;throw Error('CLOUD_RECOVERY_OWNER_UNKNOWN');}throw Error('CLOUD_RECOVERY_OWNER_STILL_RUNNING');}
const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';
async function logicalProof(root:string,fixtureId:string){
 const version=join(root,'database/PG_VERSION');await noLinks(version);if(!(await lstat(version)).isFile())throw Error('CLOUD_RECOVERY_EXISTING_DATABASE_REQUIRED');
 const db=await PGliteDatabase.persistent(join(root,'database'));try{
  const ids=(await db.query<{id:string}>('SELECT id FROM nexrep_synthetic_cloud_scope')).rows;if(ids.length!==1||ids[0]?.id!==fixtureId)throw Error('CLOUD_RECOVERY_DATABASE_NOT_SYNTHETIC');
  return await db.transaction(async tx=>{await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');const proof=[];for(const {table_name:name} of(await tx.query<{table_name:string}>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name")).rows){const columns=(await tx.query<{column_name:string}>("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",[name])).rows.map(r=>r.column_name);const rows=(await tx.query(`SELECT row_to_json(t)::text AS row FROM (SELECT ${columns.map(quote).join(',')} FROM ${quote(name)}) t ORDER BY row_to_json(t)::text`)).rows;proof.push({name,columns,sha256:hash(JSON.stringify(rows))});}return proof;});
 }finally{await db.close();}
}
async function syntheticRoot(root:string,fixtureId:string){await noLinks(root);const marker=join(root,'.nexrep-synthetic-fixture.json');await noLinks(marker);const m=JSON.parse(await readFile(marker,'utf8'));if(m.syntheticOnly!==true||m.fixtureId!==fixtureId||m.writerStopped!==true)throw Error('CLOUD_RECOVERY_NON_SYNTHETIC_ROOT');}
/** Explicit recovery of a passed SHA-pinned SYNTHETIC journal only. No scanning,
 * migrations, automatic lease/lock stealing or production resume. Changed DB
 * checkpoint bytes require reopening an attested, closed synthetic DB for
 * read-only complete logical verification. All trees verify BEFORE rename. */
export async function recoverSyntheticCloudRelease(input:{workspace:string;journalPath:string;journalSha256:string;syntheticProfile:string;license:CloudLicensePort}){
 const scope=await syntheticWorkspace(input.workspace),path=ownedPath(scope.workspace,input.journalPath);await noLinks(path);const stat=await lstat(path);if(!stat.isFile()||stat.size>16*1024**2)throw Error('CLOUD_RECOVERY_JOURNAL_INVALID');
 const bytes=await readFile(path);if(hash(bytes)!==Sha.parse(input.journalSha256))throw Error('CLOUD_RECOVERY_JOURNAL_CHANGED');const j=CompleteJournal.parse(JSON.parse(bytes.toString()));
 if(j.fixtureId!==scope.fixtureId)throw Error('CLOUD_RECOVERY_WORKSPACE_CONFLICT');if(j.phase==='COMMITTED')throw Error('CLOUD_RECOVERY_COMMITTED_RELEASE_REQUIRES_REVIEW');dead(j.ownerPid);
 const roots=[j.coreRoot,j.volumeRoot,j.coreStage,j.volumeStage,j.coreRetired,j.volumeRetired,j.coreBackup,j.volumeBackup];for(const root of roots)ownedPath(scope.workspace,root);disjointSyntheticPaths(roots);
 const profile=resolve(input.syntheticProfile),allowedProfiles=[join(resolve(j.volumeRoot),'license'),join(resolve(j.volumeRetired),'license')];if(!allowedProfiles.includes(profile))throw Error('CLOUD_RECOVERY_EXPLICIT_ORIGINAL_PROFILE_REQUIRED');await assertSyntheticIdentityScope(scope.workspace,profile);input.license.assertReady();
 return exclusiveSyntheticOperation(scope.workspace,'cloud-release-recovery',async()=>{
  if(hash(await readFile(path))!==input.journalSha256)throw Error('CLOUD_RECOVERY_JOURNAL_CHANGED');
  const floor=join(scope.workspace,'.synthetic-release-floor.json');await noLinks(floor);const floorHash=hash(await readFile(floor)),rollForward=floorHash!==j.trustFloorBeforeSha256&&j.recoveryFormat===3&&floorHash===j.trustFloorAfterSha256;
  if(floorHash!==j.trustFloorBeforeSha256&&!rollForward)throw Error('CLOUD_RECOVERY_TRUST_FLOOR_CHANGED');
  const lock=join(scope.workspace,'.cloud-release.lock');let lockBytes:Buffer|undefined;
  if(await exists(lock)){await noLinks(lock);lockBytes=await readFile(lock);const owner=JSON.parse(lockBytes.toString());if(Object.keys(owner).join(',')!=='pid'||owner.pid!==j.ownerPid)throw Error('CLOUD_RECOVERY_UPGRADE_LOCK_CONFLICT');dead(owner.pid);}
  else if(j.phase!=='ROLLED_BACK')throw Error('CLOUD_RECOVERY_UPGRADE_LOCK_REQUIRED');
  const domains=[{root:j.coreRoot,retired:j.coreRetired,stage:j.coreStage,backup:j.coreBackup,old:j.coreBefore,next:j.stageCore,oldDirectories:j.coreBeforeDirectories,nextDirectories:j.stageCoreDirectories,manifest:j.coreBackupManifestSha256,failed:join(scope.workspace,'cloud-core-failed-'+j.nonce)},{root:j.volumeRoot,retired:j.volumeRetired,stage:j.volumeStage,backup:j.volumeBackup,old:j.originalVolume,next:j.stageVolume,oldDirectories:j.volumeBeforeDirectories,nextDirectories:j.stageVolumeDirectories,manifest:j.backupManifestSha256,failed:join(scope.workspace,'cloud-volume-failed-'+j.nonce)}];
  disjointSyntheticPaths([...roots,...domains.map(d=>d.failed)]);
  // Inspect all roots first. A changed new Core must not cause a partial
  // rollback of the Volume before its conflict is discovered.
  const plans=[];
  for(const d of domains){
   await syntheticRoot(d.backup,scope.fixtureId);const mp=join(d.backup,'.synthetic-backup-manifest.json');await noLinks(mp);if(hash(await readFile(mp))!==d.manifest)throw Error('CLOUD_RECOVERY_BACKUP_MANIFEST_CHANGED');
   const backup=await tree(d.backup);if(canonical(backup.filter(f=>f.path!=='.synthetic-backup-manifest.json'))!==canonical(d.old)||JSON.stringify(await directories(d.backup))!==JSON.stringify(d.oldDirectories))throw Error('CLOUD_RECOVERY_BACKUP_BYTES_CHANGED');
   const actual=new Map<string,'OLD'|'NEW'>(),hasRetired=await exists(d.retired);for(const r of [d.root,d.retired,d.stage,d.failed])if(await exists(r)){
    await syntheticRoot(r,scope.fixtureId);const h=canonical(await tree(r)),dirs=JSON.stringify(await directories(r)),old=h===canonical(d.old)&&dirs===JSON.stringify(d.oldDirectories),next=h===canonical(d.next)&&dirs===JSON.stringify(d.nextDirectories);
    if(old&&next)actual.set(r,r===d.retired||r===d.root&&!hasRetired?'OLD':'NEW');else if(old)actual.set(r,'OLD');else if(next)actual.set(r,'NEW');else{
     const notDb=(f:{path:string})=>!f.path.startsWith('database/'),notDbDir=(p:string)=>p!=='database'&&!p.startsWith('database/');
     if(d.root!==j.volumeRoot||r===d.retired||j.recoveryFormat!==3||!j.stageTableProof||canonical((await tree(r)).filter(notDb))!==canonical(d.next.filter(notDb))||JSON.stringify((await directories(r)).filter(notDbDir))!==JSON.stringify(d.nextDirectories.filter(notDbDir)))throw Error('CLOUD_RECOVERY_TREE_CHANGED_REVIEW_REQUIRED');
     await assertSyntheticIdentityScope(scope.workspace,join(r,'license'));await inspectCloudExtensionLayout(r,j.binding);
     const f=await PersistentCloudMaintenanceFence.openExisting(join(r,'upgrade-control'),cloudVolumeBindingSha256(j.binding),input.license),writers=await CloudWriterRegistry.openExisting(f,j.writerInventory),closure=await writers.waitAllClosed(await writers.currentMaintenanceTicket());if(closure.stateSha256!==j.closureSha256)throw Error('CLOUD_RECOVERY_CLOSURE_CHANGED');
     // Controlled PGlite verification may change physical checkpoint bytes.
     // Accept that difference only after exact whole-schema/table proof; any
     // newer business row or unknown table blocks an old-data rollback.
     if(JSON.stringify(await logicalProof(r,scope.fixtureId))!==JSON.stringify(j.stageTableProof))throw Error('CLOUD_RECOVERY_NEW_DATABASE_WRITES_REQUIRE_REVIEW');actual.set(r,'NEW');
    }}
   const old=[...actual].filter(([,kind])=>kind==='OLD'),next=[...actual].filter(([,kind])=>kind==='NEW');
   if(old.length!==1||next.length!==1||![d.root,d.retired].includes(old[0]![0])||![d.root,d.stage,d.failed].includes(next[0]![0])||actual.has(d.retired)&&actual.get(d.retired)!=='OLD'||actual.has(d.stage)&&actual.get(d.stage)!=='NEW'||actual.has(d.failed)&&actual.get(d.failed)!=='NEW')throw Error('CLOUD_RECOVERY_PAIR_TOPOLOGY_CONFLICT');
   plans.push({...d,oldAt:old[0]![0],nextAt:next[0]![0]});
  }
  const volume=plans[1]!,originalVolume=volume.oldAt;
  await inspectCloudExtensionLayout(originalVolume,j.binding as CloudVolumeBinding);
  const fence=await PersistentCloudMaintenanceFence.openExisting(join(originalVolume,'upgrade-control'),cloudVolumeBindingSha256(j.binding),input.license),registry=await CloudWriterRegistry.openExisting(fence,j.writerInventory),ticket=await registry.currentMaintenanceTicket(),closure=await registry.waitAllClosed(ticket);
  if(closure.stateSha256!==j.closureSha256)throw Error('CLOUD_RECOVERY_CLOSURE_CHANGED');
  if(rollForward){
   if(!j.restartReceipt||plans.some(d=>d.nextAt!==d.root))throw Error('CLOUD_RECOVERY_ADVANCED_FLOOR_PAIR_CONFLICT');
   const currentFence=await PersistentCloudMaintenanceFence.openExisting(join(j.volumeRoot,'upgrade-control'),cloudVolumeBindingSha256(j.binding),input.license),currentRegistry=await CloudWriterRegistry.openExisting(currentFence,j.writerInventory);
   const permit=await verifySyntheticCloudRestart({workspace:scope.workspace,volumeRoot:j.volumeRoot,syntheticProfile:join(j.volumeRoot,'license'),binding:j.binding,registry:currentRegistry,migrations:await readCloudReleaseMigrations(join(j.coreRoot,'database/migrations')),receiptPath:j.restartReceipt.path,receiptSha256:j.restartReceipt.sha256});
   dead(j.ownerPid);if(!lockBytes||hash(await readFile(lock))!==hash(lockBytes))throw Error('CLOUD_RECOVERY_UPGRADE_LOCK_CONFLICT');
   j.stageVolume=await tree(j.volumeRoot);j.stageVolumeDirectories=await directories(j.volumeRoot);j.phase='COMMITTED';await writeDurableJson(path,j);await rename(lock,lock+'.recovered-'+randomUUID());
   return {status:'ROLLED_FORWARD' as const,journalPath:path,journalSha256:hash(await readFile(path)),alreadyRecovered:false,remainsFenced:true,licenseActivationCalls:0,productionCapable:false,permit,restartRegistry:currentRegistry};
  }
  if(j.phase==='ROLLED_BACK'){if(plans.some(d=>d.oldAt!==d.root))throw Error('CLOUD_RECOVERY_ROLLBACK_RECEIPT_CONFLICT');return {status:'ROLLED_BACK' as const,journalPath:path,journalSha256:input.journalSha256,alreadyRecovered:true,remainsFenced:true,licenseActivationCalls:0,productionCapable:false};}
  // No mutation of the installation occurs until all preconditions above pass.
  dead(j.ownerPid);if(!lockBytes||hash(await readFile(lock))!==hash(lockBytes))throw Error('CLOUD_RECOVERY_UPGRADE_LOCK_CONFLICT');j.phase='ROLLING_BACK';await writeDurableJson(path,j);
  for(const d of [...plans].reverse()){
   if(d.oldAt===d.root)continue;
   if(d.nextAt===d.root)await rename(d.root,d.failed);
   await rename(d.retired,d.root);
  }
  for(const d of plans)if(canonical(await tree(d.root))!==canonical(d.old)||JSON.stringify(await directories(d.root))!==JSON.stringify(d.oldDirectories))throw Error('CLOUD_RECOVERY_FINAL_BYTES_CHANGED');
  await assertSyntheticIdentityScope(scope.workspace,join(j.volumeRoot,'license'));
  // Keep the original owner receipt for audit. Never delete or reuse a lock
  // from an unknown process; the ordinary updater also checks recovery lock.
  if(hash(await readFile(lock))!==hash(lockBytes))throw Error('CLOUD_RECOVERY_UPGRADE_LOCK_CONFLICT');await rename(lock,lock+'.recovered-'+randomUUID());
  j.phase='ROLLED_BACK';await writeDurableJson(path,j);const finalBytes=await readFile(path);
  return {status:'ROLLED_BACK' as const,journalPath:path,journalSha256:hash(finalBytes),alreadyRecovered:false,remainsFenced:true,licenseActivationCalls:0,productionCapable:false};
 });
}
