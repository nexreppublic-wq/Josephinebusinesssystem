import {readFile,readdir,lstat,rename,mkdir,copyFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';
import {upgradeOfflineSqlInstallation} from './verified-sql-upgrade.js';
import {assertSyntheticIdentityScope,exclusiveSyntheticOperation,noLinks,ownedPath,writeDurableJson,disjointSyntheticPaths} from './synthetic-scope.js';

async function inventory(root:string,prefix=''):Promise<{path:string;sha256:string}[]>{
  await noLinks(root);const result:{path:string;sha256:string}[]=[];
  for(const entry of (await readdir(join(root,prefix),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    const path=prefix?prefix+'/'+entry.name:entry.name,target=ownedPath(root,join(root,path));await noLinks(target);
    if(entry.isDirectory())result.push(...await inventory(root,path));
    else if(entry.isFile())result.push({path,sha256:createHash('sha256').update(await readFile(target)).digest('hex')});
    else throw new Error('OFFLINE_SPECIAL_FILE_FORBIDDEN');
  }return result;
}
const digest=(files:unknown)=>createHash('sha256').update(JSON.stringify(files)).digest('hex');
async function exists(path:string){try{await lstat(path);return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
type Journal={schema:1;syntheticOnly:true;fixtureId:string;source:string;staging:string;retired:string;failed:string;profile:string;
  profileBackup:string;profileDigest:string;originalDigest:string;stagedDigest:string;releaseId:string;phase:'PREPARED'|'RETIRED'|'INSTALLED'|'COMMITTED'|'ROLLED_BACK'};
function journalPath(workspace:string){return join(workspace,'.offline-directory-upgrade.json');}
async function validJournal(workspace:string,profile:string|undefined){
  const scope=await assertSyntheticIdentityScope(workspace,profile),path=journalPath(workspace);await noLinks(path);
  const j=JSON.parse(await readFile(path,'utf8')) as Journal;
  if(j.schema!==1||j.syntheticOnly!==true||j.fixtureId!==scope.fixtureId||resolve(j.profile)!==scope.profile
    ||!['PREPARED','RETIRED','INSTALLED','COMMITTED','ROLLED_BACK'].includes(j.phase))throw new Error('OFFLINE_JOURNAL_INVALID');
  for(const p of [j.source,j.staging,j.retired,j.failed,j.profileBackup])ownedPath(workspace,p);
  disjointSyntheticPaths([j.source,j.staging,j.retired,j.failed,j.profileBackup,scope.profile]);
  if(digest(await inventory(scope.profile))!==j.profileDigest||digest(await inventory(j.profileBackup))!==j.profileDigest)throw new Error('OFFLINE_PRIVATE_PROFILE_CHANGED');
  return j;
}
async function rollback(workspace:string,profile:string|undefined,allowCommitted=false){
  const j=await validJournal(workspace,profile);
  if(j.phase==='ROLLED_BACK')return {status:'ROLLED_BACK' as const,activeRoot:j.source};
  if(j.phase==='COMMITTED'&&!allowCommitted)return {status:'OFFLINE_PASS' as const,activeRoot:j.source};
  // Infer crash location from both paths AND sealed bytes, never just the last journal label.
  if(await exists(j.retired)){
    if(digest(await inventory(j.retired))!==j.originalDigest)throw new Error('OFFLINE_RETIRED_INSTALLATION_CHANGED');
    if(await exists(j.source)){
      if(await exists(j.failed)||digest(await inventory(j.source))!==j.stagedDigest)throw new Error('OFFLINE_POST_UPGRADE_WRITES_REQUIRE_REVIEW');
      await rename(ownedPath(workspace,j.source),ownedPath(workspace,j.failed));
    }
    await rename(ownedPath(workspace,j.retired),ownedPath(workspace,j.source));
  }else if(!await exists(j.source)||digest(await inventory(j.source))!==j.originalDigest)throw new Error('OFFLINE_ORIGINAL_RECOVERY_UNPROVEN');
  j.phase='ROLLED_BACK';await writeDurableJson(journalPath(workspace),j);
  await writeDurableJson(join(workspace,'.synthetic-active-root.json'),{syntheticOnly:true,fixtureId:j.fixtureId,root:j.source});
  return {status:'ROLLED_BACK' as const,activeRoot:j.source};
}
/** Actual directory rename in a synthetic sandbox, NOT a production installer.
 * Managed DB closes before backup; original tree and failed candidates are retained.
 * No running-service lock or power-loss guarantee; callers must stop all writers.
 * checkpoint is a synthetic fault-injection seam, never a migration callback. */
export async function executeOfflineDirectoryUpgrade(input:Omit<Parameters<typeof upgradeOfflineSqlInstallation>[0],'database'> & {
  syntheticProfile:string;checkpoint?:(phase:'RETIRED'|'INSTALLED')=>Promise<void>;
}){
  const scope=await assertSyntheticIdentityScope(input.workspace,input.syntheticProfile);
  const source=ownedPath(scope.workspace,input.source);await noLinks(source);
  disjointSyntheticPaths([source,scope.profile]);
  const mark=JSON.parse(await readFile(join(source,'.nexrep-synthetic-fixture.json'),'utf8'));
  if(mark.syntheticOnly!==true||mark.fixtureId!==scope.fixtureId||mark.writerStopped!==true)throw new Error('SYNTHETIC_STOPPED_INSTALLATION_REQUIRED');
  const dbRelative=input.databaseRelativePath??'storage/runtime-db';
  if(!/^(?:storage|database\/runtime)\/[A-Za-z0-9_/-]+$/.test(dbRelative)||dbRelative.split('/').some(p=>!p||p==='..'||p==='.'))throw new Error('OFFLINE_DB_PATH_INVALID');
  const dbPath=ownedPath(source,join(source,dbRelative));await noLinks(dbPath);
  return exclusiveSyntheticOperation(scope.workspace,'directory-upgrade',async()=>{
    if(await exists(journalPath(scope.workspace))){
      const previous=await validJournal(scope.workspace,scope.profile);
      if(!['COMMITTED','ROLLED_BACK'].includes(previous.phase)||resolve(previous.source)!==source)throw new Error('OFFLINE_PENDING_RECOVERY_REQUIRED');
      // The same executor can advance another signed version; keep every old receipt.
      await rename(journalPath(scope.workspace),join(scope.workspace,'.offline-directory-upgrade.'+randomUUID()+'.completed.json'));
    }
    const db=await PGliteDatabase.persistent(dbPath);
    // The SQL wrapper owns and closes the managed writer on a completed attempt.
    // Preflight rejection happens before that ownership transfer; close only then.
    let prepared;try{prepared=await upgradeOfflineSqlInstallation({...input,source,database:db});}
    catch(error){try{await db.close();}catch{/* already closed by the wrapper */}throw error;}
    if(prepared.status!=='OFFLINE_PASS')return prepared;
    const staging=ownedPath(scope.workspace,prepared.activeRoot);await noLinks(staging);
    const id=randomUUID(),profileBackup=join(scope.workspace,'private-profile-backup-'+id);await mkdir(profileBackup);
    const profileFiles=await inventory(scope.profile);
    for(const f of profileFiles){const destination=ownedPath(profileBackup,join(profileBackup,f.path));await mkdir(resolve(destination,'..'),{recursive:true});await copyFile(join(scope.profile,f.path),destination);}
    const j:Journal={schema:1,syntheticOnly:true,fixtureId:scope.fixtureId,source,staging,retired:join(scope.workspace,'retired-installation-'+id),failed:join(scope.workspace,'failed-installation-'+id),profile:scope.profile,profileBackup,
      profileDigest:digest(profileFiles),originalDigest:digest(await inventory(source)),stagedDigest:digest(await inventory(staging)),releaseId:prepared.releaseId,phase:'PREPARED'};
    if(digest(await inventory(profileBackup))!==j.profileDigest)throw new Error('OFFLINE_PRIVATE_BACKUP_INVALID');
    await writeDurableJson(journalPath(scope.workspace),j);
    try{
      await rename(ownedPath(scope.workspace,source),ownedPath(scope.workspace,j.retired));j.phase='RETIRED';await writeDurableJson(journalPath(scope.workspace),j);await input.checkpoint?.('RETIRED');
      await rename(ownedPath(scope.workspace,staging),ownedPath(scope.workspace,source));j.phase='INSTALLED';await writeDurableJson(journalPath(scope.workspace),j);await input.checkpoint?.('INSTALLED');
      if(digest(await inventory(source))!==j.stagedDigest)throw new Error('OFFLINE_SWITCH_INTEGRITY_FAILED');
      await validJournal(scope.workspace,scope.profile);
      await writeDurableJson(join(scope.workspace,'.synthetic-active-root.json'),{syntheticOnly:true,fixtureId:scope.fixtureId,root:source,releaseId:j.releaseId});
      j.phase='COMMITTED';await writeDurableJson(journalPath(scope.workspace),j);
      return {...prepared,activeRoot:source,retainedOriginal:j.retired,privateProfileBackup:profileBackup,activationKind:'ISOLATED_DIRECTORY_RENAME' as const};
    }catch{
      return {...await rollback(scope.workspace,scope.profile),activationKind:'ISOLATED_DIRECTORY_RENAME' as const,licenseActivationCalls:0};
    }
  });
}
/** A dead process may be recovered; an alive/unknown owner and post-switch writes stop. */
export async function recoverOfflineDirectoryUpgrade(workspace:string,profile:string|undefined,allowCommittedRollback=false){
  await assertSyntheticIdentityScope(workspace,profile);
  return exclusiveSyntheticOperation(workspace,'directory-upgrade',()=>rollback(workspace,profile,allowCommittedRollback),true);
}
