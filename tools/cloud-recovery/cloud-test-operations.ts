// Internal phase-two executor API only. No HTTP/CLI auto-entry, default paths,
// credential collection, Authority call, original restore or production grant.
import {mkdir,open,readFile,unlink,lstat} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {join,resolve,relative,isAbsolute,sep,dirname} from 'node:path';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';
import type {ApplicationDatabase} from '../../database/database.js';
import {noLinks} from '../../core/student-update/synthetic-scope.js';
import {prepareNormalCloudShutdown,sealNormalCloudShutdown,type CleanRestartContext} from '../../core/student-update/cloud-clean-restart.js';
const codecSHA256='4773e601acad6c80d7246b418a6f112e55b08b53b39913f79a24194d78efe4d8';
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
function fail(code:string):never{throw Error(code);}
const overlaps=(a:string,b:string)=>{const r=relative(resolve(a),resolve(b));return !r||!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};
async function logicalProof(db:ApplicationDatabase){return db.transaction(async tx=>{
 await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
 const tables=(await tx.query<{table_name:string}>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name")).rows;
 const result=[];for(const {table_name:name} of tables){
  const columns=(await tx.query<{column_name:string}>("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",[name])).rows.map(r=>r.column_name);
  const rows=(await tx.query('SELECT row_to_json(t)::text AS row FROM "'+name.replaceAll('"','""')+'" t ORDER BY row_to_json(t)::text')).rows;
  result.push({name,columns,rows:rows.length,sha256:sha(JSON.stringify(rows))});
 }return result;
});}
export async function performApprovedCloudTestColdBackup(i:{
 mode:'OWNER_APPROVED_NONPRODUCTION_E2E';context:CleanRestartContext;key:Buffer;
 anchorRoot:string;archiveFolder:string;restoreRoot:string;
 assertExactOwnerTestScope:()=>Promise<void>;
 confirmExternalEncryptedCopy:(archive:{file:string;sha256:string})=>Promise<{sha256:string;storedOutsideService:true}>;
}){
 if(i.mode!=='OWNER_APPROVED_NONPRODUCTION_E2E'||typeof i.assertExactOwnerTestScope!=='function'||typeof i.confirmExternalEncryptedCopy!=='function')fail('EXPLICIT_OWNER_TEST_OPERATION_REQUIRED');
 await i.assertExactOwnerTestScope();const c=i.context;c.license.assertReady();
 for(const p of [i.anchorRoot,i.archiveFolder,i.restoreRoot]){if(!isAbsolute(p)||resolve(p)===dirname(resolve(p))||overlaps(c.volumeRoot,p)||overlaps(p,c.volumeRoot))fail('CLOUD_BACKUP_DESTINATION_MUST_BE_EXTERNAL');await noLinks(dirname(p));}
 const destinations=[i.anchorRoot,i.archiveFolder,i.restoreRoot];for(let a=0;a<destinations.length;a++)for(let b=a+1;b<destinations.length;b++)if(overlaps(destinations[a]!,destinations[b]!)||overlaps(destinations[b]!,destinations[a]!))fail('CLOUD_BACKUP_DESTINATION_OVERLAP');
 if(!Buffer.isBuffer(i.key)||i.key.length!==32)fail('PRIVATE_RECOVERY_KEY_REQUIRED');
 const codecPath=new URL('./streaming-backup-v2.mjs',import.meta.url);if(sha(await readFile(codecPath))!==codecSHA256)fail('CLOUD_SHARED_CODEC_CHANGED');
 const codec=await import(codecPath.href);
 const intent=await prepareNormalCloudShutdown(c),lock=join(c.volumeRoot,'tmp','owner-test-cold-backup.lock'),nonce=randomUUID();
 await noLinks(dirname(lock));const lockHandle=await open(lock,'wx',0o600);
 await lockHandle.writeFile(JSON.stringify({kind:'OWNER_TEST_COLD_BACKUP',nonce,pid:process.pid}));await lockHandle.sync();
 let original:ApplicationDatabase|undefined,proof:ApplicationDatabase|undefined;
 try{
  const ticket=await c.registry.fence.beginMaintenance();
  // Existing gateway observes maintenance and closes its declared resources.
  const closure=await c.registry.waitAllClosed(ticket,45000);
  const stillClosed=async()=>{c.license.assertReady();const current=await c.registry.waitAllClosed(ticket);if(current.stateSha256!==closure.stateSha256)fail('CLOUD_BACKUP_CLOSURE_CHANGED');};
  await stillClosed();await noLinks(join(c.volumeRoot,'database','PG_VERSION'));
  if(!(await lstat(join(c.volumeRoot,'database','PG_VERSION'))).isFile())fail('CLOUD_EXISTING_DATABASE_REQUIRED');
  // Controlled cold reader only after the original database owner has closed.
  original=await PGliteDatabase.persistent(join(c.volumeRoot,'database'));const before=await logicalProof(original);await original.close();original=undefined;
  // The cold reader may checkpoint physical bytes: seal AFTER it is closed.
  const sealed=await sealNormalCloudShutdown(intent);await stillClosed();
  await mkdir(i.anchorRoot,{mode:0o700});await mkdir(i.archiveFolder,{mode:0o700});
  await readFile(join(c.volumeRoot,'student-volume.json')); // Existing-only, never bootstrap.
  const anchor=await open(join(i.anchorRoot,'cloud-backup-context.json'),'wx',0o600);try{await anchor.writeFile(JSON.stringify({kind:'OWNER_INTERNAL_TEST_BACKUP',binding:c.registry.fence.bindingSha256,automaticRestore:false}));await anchor.sync();}finally{await anchor.close();}
  const receipt={bindingSha256:c.registry.fence.bindingSha256};
  const maintenance={assertStillClosed:stillClosed,assertPrivateDestination:async(p:string)=>{
    if(![i.anchorRoot,i.archiveFolder,i.restoreRoot].some(root=>resolve(p)===resolve(root)||overlaps(root,p)))fail('CLOUD_BACKUP_DESTINATION_SCOPE');
    await noLinks(p);if(process.platform!=='win32'&&((await lstat(p)).mode&0o077))fail('CLOUD_PRIVATE_BACKUP_PERMISSIONS_REQUIRED');
  }};
  const archived=await codec.archiveStreamingV2({source:c.volumeRoot,profile:i.anchorRoot,folder:i.archiveFolder,key:i.key,binding:receipt.bindingSha256,receipt,maintenance,limits:{maxBytes:512*1024**2,maxFileBytes:256*1024**2}});
  const exported=await i.confirmExternalEncryptedCopy({file:archived.file,sha256:archived.sha256});
  if(exported.storedOutsideService!==true||exported.sha256!==archived.sha256)fail('CLOUD_BACKUP_DURABLE_EXPORT_NOT_VERIFIED');
  const restored=await codec.restoreStreamingV2({file:archived.file,expectedSha256:archived.sha256,destination:i.restoreRoot,key:i.key,binding:receipt.bindingSha256,receipt,maintenance,limits:{maxBytes:512*1024**2,maxFileBytes:256*1024**2}});
  for(let n=0;n<2;n++){
    await stillClosed();proof=await PGliteDatabase.persistent(join(restored.installation,'database'));
    if(JSON.stringify(await logicalProof(proof))!==JSON.stringify(before))fail('CLOUD_BACKUP_LOGICAL_RESTORE_MISMATCH');await proof.close();proof=undefined;
  }
  await stillClosed();return {kind:'OWNER_INTERNAL_CLOUD_TEST_BACKUP_PROOF',productionCapable:false,archiveSha256:archived.sha256,logicalSha256:sha(JSON.stringify(before)),tables:before.length,proofDatabaseReopens:2,originalVolumeReplaced:false,sourceColdReceipt:sealed.receiptSha256,temporaryLocks:'Archived as maintenance metadata; never automatically apply proof to original Volume.',keyReturnedOrLogged:false,licenseActivationCalls:0};
 }finally{
  let readersClosed=true;try{await proof?.close();}catch{readersClosed=false;}try{await original?.close();}catch{readersClosed=false;}
  await lockHandle.close();if(!readersClosed)fail('CLOUD_COLD_READER_CLOSE_NOT_VERIFIED');
  const owner=JSON.parse(await readFile(lock,'utf8'));if(owner.nonce!==nonce||owner.pid!==process.pid)fail('CLOUD_BACKUP_LOCK_OWNER_CHANGED');await unlink(lock);
 }
}
