import {readFile,writeFile,lstat} from 'node:fs/promises';
import {join,resolve,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';
import {inspectReleaseCore} from '../../core/student-update/installation-integrity.js';
import {verifyOfficialRelease} from '../../core/student-update/release-lifecycle.js';
import {trustedReleasePublicKey} from '../../core/student-update/release-trust.js';
import {isStudentOwnedPath} from '../../core/student-update/upgrade-preflight.js';
import {upgradeOfflineSqlInstallation} from '../../core/student-update/verified-sql-upgrade.js';
const operation=z.object({workspace:z.string(),source:z.string(),payloadRoot:z.string(),trustAnchorPath:z.string(),databaseRelativePath:z.string(),installed:z.any(),catalog:z.array(z.any()),targetId:z.string()}).strict();
const child=(parent:string,path:string)=>{const delta=relative(parent,path);return Boolean(delta)&&!delta.startsWith('..')&&!delta.includes(':');};
/** Offline adapter only; refuses unmarked real installations before opening DB. */
export async function stageOfflineRelease(raw:unknown){
  const input=operation.parse(raw),workspace=resolve(input.workspace),source=resolve(input.source),payloadRoot=resolve(input.payloadRoot),anchorPath=resolve(input.trustAnchorPath);
  if(!child(workspace,source)||!child(workspace,payloadRoot)||!child(workspace,anchorPath)||source===payloadRoot||child(source,payloadRoot)||anchorPath===payloadRoot||child(payloadRoot,anchorPath))throw new Error('OFFLINE_OPERATION_SCOPE_INVALID');
  await inspectReleaseCore(workspace,[]);await inspectReleaseCore(source,[]);await inspectReleaseCore(payloadRoot,[]);
  const marker=JSON.parse(await readFile(join(workspace,'.nexrep-synthetic-workspace.json'),'utf8')),owner=JSON.parse(await readFile(join(source,'.nexrep-synthetic-fixture.json'),'utf8'));
  if(marker.syntheticOnly!==true||owner.syntheticOnly!==true||owner.writerStopped!==true||marker.fixtureId!==owner.fixtureId)throw new Error('OFFLINE_FIXTURE_REQUIRED');
  const anchor=JSON.parse(await readFile(anchorPath,'utf8')),key=trustedReleasePublicKey(anchor);
  verifyOfficialRelease(input.installed.release,input.installed.signature,key);
  for(const entry of input.catalog)verifyOfficialRelease(entry.release,entry.signature,key);
  const target=input.catalog.find(r=>r.release.releaseId===input.targetId);if(!target)throw new Error('UPGRADE_TARGET_NOT_IN_CATALOG');
  if(target.release.files.some((f:{path:string})=>isStudentOwnedPath(f.path)))throw new Error('RELEASE_CONTAINS_STUDENT_DATA');
  const inspected=await inspectReleaseCore(payloadRoot,target.release.files.map((f:{path:string})=>f.path));
  if(inspected.length!==target.release.files.length||inspected.some(f=>target.release.files.find((x:{path:string})=>x.path===f.path)?.sha256!==f.sha256))throw new Error('RELEASE_PAYLOAD_INTEGRITY_FAILED');
  if(!/^(?:storage|database\/runtime)\/[A-Za-z0-9_/-]+$/.test(input.databaseRelativePath)||input.databaseRelativePath.split('/').some(p=>!p||p==='.'||p==='..'))throw new Error('OFFLINE_DB_PATH_INVALID');
  let cursor=source;for(const part of input.databaseRelativePath.split('/')){cursor=join(cursor,part);if((await lstat(cursor)).isSymbolicLink())throw new Error('OFFLINE_DB_LINK_FORBIDDEN');}
  if(!(await lstat(join(cursor,'PG_VERSION'))).isFile())throw new Error('OFFLINE_DATABASE_MISSING');
  const payload=new Map<string,Uint8Array>();for(const f of inspected)payload.set(f.path,await readFile(join(payloadRoot,f.path)));
  const database=await PGliteDatabase.persistent(cursor);
  try{const result=await upgradeOfflineSqlInstallation({...input,workspace,source,database,trustAnchor:anchor,payload});
    await writeFile(join(workspace,'offline-upgrade-result-'+randomUUID()+'.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});return result;
  }finally{try{await database.close();}catch(error){if(!String(error).includes('PGlite is closed'))throw error;}}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{const result=await stageOfflineRelease(JSON.parse(await readFile(process.argv[2]??'','utf8')));console.log(JSON.stringify(result));if(result.status!=='OFFLINE_PASS')process.exitCode=1;}
  catch(error){console.error(error instanceof Error&&/^[A-Z][A-Z0-9_]+$/.test(error.message)?error.message:'OFFLINE_UPGRADE_REJECTED');process.exitCode=1;}
}
