import {readFile,writeFile,mkdir,lstat,rename} from 'node:fs/promises';
import {join,resolve,relative,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {inspectReleaseCore,backupSyntheticInstallation,restoreSyntheticInstallation} from './installation-integrity.js';
import {isStudentOwnedPath} from './upgrade-preflight.js';
import {verifyOfficialRelease,lifecycleUpgradePlan,type OfficialRelease,type MigrationDeclaration} from './release-lifecycle.js';
import {trustedReleasePublicKey,type ReleaseTrustAnchor} from './release-trust.js';
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
type Signed={release:OfficialRelease;signature:string};
/** No production entry point. Original installation is never overwritten.
 * Activation is a test workspace pointer, not a Desktop/Railway deployment. */
export async function executeSyntheticUpgrade(input:{workspace:string;source:string;installed:Signed;catalog:Signed[];targetId:string;trustAnchor:ReleaseTrustAnchor;databaseRelativePath?:string;
  appliedMigrations:MigrationDeclaration[];targetMigrations:MigrationDeclaration[];payload:ReadonlyMap<string,Uint8Array>;
  migrations?:ReadonlyMap<string,{sha256:string;run:(stagingRoot:string)=>Promise<void>}>;
  verifyBusinessData:(stagingRoot:string)=>Promise<boolean>;failAfterCore?:boolean;afterCore?:(stagingRoot:string)=>Promise<void>}){
  const workspace=resolve(input.workspace),source=resolve(input.source),delta=relative(workspace,source);
  const dbRelative=input.databaseRelativePath??'storage/runtime-db';
  if(!/^(?:storage|database\/runtime)\/[A-Za-z0-9_/-]+$/.test(dbRelative)||dbRelative.split('/').some(p=>!p||p==='.'||p==='..'))throw new Error('SYNTHETIC_DATABASE_PATH_INVALID');
  if(!delta||delta.startsWith('..')||delta.includes(':'))throw new Error('SYNTHETIC_UPGRADE_SCOPE_INVALID');
  const marker=JSON.parse(await readFile(join(workspace,'.nexrep-synthetic-workspace.json'),'utf8'));
  const sourceMarker=JSON.parse(await readFile(join(source,'.nexrep-synthetic-fixture.json'),'utf8'));
  if(marker.syntheticOnly!==true||sourceMarker.syntheticOnly!==true||sourceMarker.writerStopped!==true||marker.fixtureId!==sourceMarker.fixtureId)throw new Error('SYNTHETIC_STOPPED_INSTALLATION_REQUIRED');
  const publicKey=trustedReleasePublicKey(input.trustAnchor);
  const installed=verifyOfficialRelease(input.installed.release,input.installed.signature,publicKey);
  const catalog=input.catalog.map(item=>verifyOfficialRelease(item.release,item.signature,publicKey));
  const target=catalog.find(r=>r.releaseId===input.targetId);if(!target)throw new Error('UPGRADE_TARGET_NOT_IN_CATALOG');
  // Migration digests belong to the signed release, not a separate caller list.
  if(target.migrations.length&&JSON.stringify(target.migrationDigests)!==JSON.stringify(input.targetMigrations)
    ||installed.migrations.length&&JSON.stringify(installed.migrationDigests)!==JSON.stringify(input.appliedMigrations))throw new Error('SIGNED_MIGRATION_DIGESTS_REQUIRED');
  const local=await inspectReleaseCore(source,[...new Set([...installed.files,...target.files].map(f=>f.path))]);
  const plan=lifecycleUpgradePlan({installed,target,catalog,local,platform:'desktop',appliedMigrations:input.appliedMigrations,targetMigrations:input.targetMigrations});
  const blockers=plan.blockers.filter(b=>b!=='MIGRATION_REVIEW_REQUIRED');if(blockers.length)throw new Error('UPGRADE_CONFLICT_BLOCKED');
  for(const migration of plan.migrationPlan)if(input.migrations?.get(migration.id)?.sha256!==migration.sha256)throw new Error('SYNTHETIC_MIGRATION_HANDLER_MISSING');
  for(const file of target.files)if(!isStudentOwnedPath(file.path)){const bytes=input.payload.get(file.path);if(!bytes||digest(bytes)!==file.sha256)throw new Error('RELEASE_PAYLOAD_INTEGRITY_FAILED');}
  const id=randomUUID(),backup=join(workspace,'backup-'+id),proof=join(workspace,'restore-proof-'+id),staging=join(workspace,'candidate-'+id);
  const baseline=await backupSyntheticInstallation(source,backup);
  for(const file of local)if(baseline.files.find(f=>f.path===file.path)?.sha256!==file.sha256)throw new Error('SOURCE_CHANGED_DURING_BACKUP');
  await restoreSyntheticInstallation(backup,proof); // Verify recovery before touching even the candidate.
  if(!await input.verifyBusinessData(proof))throw new Error('BACKUP_DATABASE_RECOVERY_NOT_VERIFIED');
  await restoreSyntheticInstallation(backup,staging);
  // Only the known synthetic PostgreSQL data root is verified semantically.
  // Vaults, assets and other storage files still require byte preservation.
  const preserved=baseline.files.filter(f=>(isStudentOwnedPath(f.path)||!target.files.some(t=>t.path===f.path))&&!f.path.startsWith(dbRelative+'/'));
  const pointer=join(workspace,'.synthetic-active-root.json');
  // Only a matching workspace-owned synthetic pointer may be changed.
  try{const info=await lstat(pointer);if(info.isSymbolicLink()||info.nlink>1)throw new Error('SYNTHETIC_POINTER_LINK_FORBIDDEN');const old=JSON.parse(await readFile(pointer,'utf8'));if(old.fixtureId!==marker.fixtureId||old.syntheticOnly!==true||resolve(old.root)!==source)throw new Error('SYNTHETIC_POINTER_INVALID');}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;await writeFile(pointer,JSON.stringify({syntheticOnly:true,fixtureId:marker.fixtureId,root:source}),{flag:'wx'});}
  const activate=async(root:string,releaseId:string)=>{const temp=pointer+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify({syntheticOnly:true,fixtureId:marker.fixtureId,root,releaseId}),{flag:'wx'});await rename(temp,pointer);};
  let failureStage='CORE_COPY';
  try{
    for(const change of plan.files){if(change.action!=='REPLACE'&&change.action!=='ADD')continue;const path=join(staging,change.path);await mkdir(dirname(path),{recursive:true});
      if(change.action==='REPLACE'&&(await lstat(path)).isSymbolicLink())throw new Error('UPGRADE_LINK_FORBIDDEN');
      await writeFile(path,input.payload.get(change.path)!,{flag:change.action==='ADD'?'wx':'w'});
    }
    if(input.failAfterCore)throw new Error('SYNTHETIC_INJECTED_FAILURE');
    await input.afterCore?.(staging);
    failureStage='SYNTHETIC_MIGRATION';for(const migration of plan.migrationPlan)await input.migrations!.get(migration.id)!.run(staging);
    for(const file of target.files)if(!isStudentOwnedPath(file.path)&&digest(await readFile(join(staging,file.path)))!==file.sha256)throw new Error('UPGRADED_CORE_INTEGRITY_FAILED');
    for(const file of preserved)if(digest(await readFile(join(staging,file.path)))!==file.sha256)throw new Error('STUDENT_DATA_OR_EXTENSION_CHANGED');
    failureStage='DATA_VERIFICATION';if(!await input.verifyBusinessData(staging))throw new Error('STUDENT_DATABASE_INTEGRITY_FAILED');
    failureStage='ATOMIC_POINTER_ACTIVATION';
    await activate(staging,target.releaseId);
    return {status:'OFFLINE_PASS' as const,activeRoot:staging,releaseId:target.releaseId,backup,recoveryProof:proof,sourceOverwritten:false,licenseActivationCalls:0,migrations:plan.migrationPlan.map(m=>m.id)};
  }catch(error){
    const restored=join(workspace,'recovered-'+id);await restoreSyntheticInstallation(backup,restored);
    if(!await input.verifyBusinessData(restored))throw new Error('ROLLBACK_DATABASE_RECOVERY_NOT_VERIFIED');
    await activate(source,installed.releaseId);
    const failureCode=error instanceof Error&&/^[A-Z][A-Z0-9_]+$/.test(error.message)?error.message:'SYNTHETIC_EXECUTION_ERROR';
    return {status:'ROLLED_BACK' as const,activeRoot:source,verifiedRecoveryRoot:restored,backup,sourceOverwritten:false,licenseActivationCalls:0,failureCode,failureStage};
  }
}
