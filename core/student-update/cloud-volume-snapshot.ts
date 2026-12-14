import {readFile} from 'node:fs/promises';import {join} from 'node:path';import {randomUUID,createHash} from 'node:crypto';import {z} from 'zod';
import type {ApplicationDatabase,SqlExecutor} from '../../database/database.js';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';
import {backupSyntheticInstallation,restoreSyntheticInstallation} from './installation-integrity.js';
import {assertSyntheticIdentityScope,ownedPath,noLinks,disjointSyntheticPaths} from './synthetic-scope.js';
import type {CloudUpgradeCoordinator} from './cloud-coordination.js';
const Binding=z.object({projectId:z.string().uuid(),environmentId:z.string().uuid(),serviceId:z.string().uuid(),volumeId:z.string().uuid()}).strict();
type BindingType=z.infer<typeof Binding>;
const hash=(b:string|Uint8Array)=>createHash('sha256').update(b).digest('hex');
const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';
async function contents(db:SqlExecutor){
  const names=(await db.query<{table_name:string}>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name")).rows;
  const tables=[];for(const {table_name:name} of names){const rows=(await db.query(`SELECT row_to_json(t)::text AS row FROM ${quote(name)} t ORDER BY row_to_json(t)::text`)).rows;tables.push({name,digest:hash(JSON.stringify(rows))});}return tables;
}
async function validate(workspace:string,root:string,profile:string,binding:BindingType){
  const scope=await assertSyntheticIdentityScope(workspace,profile);ownedPath(workspace,root);ownedPath(root,profile);await noLinks(root);
  const marker=JSON.parse(await readFile(join(root,'.nexrep-synthetic-fixture.json'),'utf8'));
  if(marker.syntheticOnly!==true||marker.fixtureId!==scope.fixtureId||marker.writerStopped!==true)throw new Error('SYNTHETIC_VOLUME_REQUIRED');
  const volume=JSON.parse(await readFile(join(root,'student-volume.json'),'utf8'));Binding.parse(binding);
  if(volume.version!==2||volume.state!=='READY'||Object.entries(binding).some(([k,v])=>volume[k]!==v))throw new Error('CLOUD_VOLUME_BINDING_CONFLICT');
  for(const dir of ['database','assets','usage','license','private-config','extensions'])await noLinks(join(root,dir));
}
/** Synthetic external Volume only. Captures all Volume bytes (including custom
 * roots), closes the controlled writer, restores a fresh proof root and reopens
 * PostgreSQL. Original Volume is never replaced. F's multi-process fence/mount
 * attestation and actual image/Volume switch remain a joint acceptance gate. */
export async function snapshotSyntheticCloudVolume(input:{workspace:string;volumeRoot:string;syntheticProfile:string;binding:BindingType;database:ApplicationDatabase;gate:CloudUpgradeCoordinator;stopWorkers:()=>Promise<void>}){
  await validate(input.workspace,input.volumeRoot,input.syntheticProfile,input.binding);
  let before:Awaited<ReturnType<typeof contents>>=[];
  const receipt=await input.gate.quiesce(input.stopWorkers,async()=>{
    before=await input.database.transaction(async tx=>{await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');return contents(tx);});await input.database.close();
  });input.gate.assertQuiesced(receipt);
  const backup=join(input.workspace,'cloud-volume-backup-'+randomUUID()),proof=join(input.workspace,'cloud-volume-proof-'+randomUUID());
  disjointSyntheticPaths([input.volumeRoot,backup,proof]);
  await backupSyntheticInstallation(input.volumeRoot,backup);
  const manifestSha256=hash(await readFile(join(backup,'.synthetic-backup-manifest.json')));
  const restored=await restoreSyntheticCloudVolume({...input,backup,destination:proof,manifestSha256,expectedTables:before});
  return {status:'OFFLINE_PASS' as const,backup,manifestSha256,verifiedRestoreRoot:proof,tables:before,licenseActivationCalls:0,originalVolumeReplaced:false,...restored};
}
export async function restoreSyntheticCloudVolume(input:{workspace:string;volumeRoot:string;syntheticProfile:string;binding:BindingType;gate:CloudUpgradeCoordinator;backup:string;destination:string;manifestSha256:string;expectedTables:{name:string;digest:string}[]}){
  input.gate.assertRestorable();
  await validate(input.workspace,input.volumeRoot,input.syntheticProfile,input.binding);
  if(input.gate.state!=='QUIESCED')throw new Error('CLOUD_VERIFIED_QUIESCENCE_REQUIRED');input.gate.license.assertReady();
  ownedPath(input.workspace,input.backup);ownedPath(input.workspace,input.destination);disjointSyntheticPaths([input.volumeRoot,input.backup,input.destination]);await noLinks(input.backup);
  if(hash(await readFile(join(input.backup,'.synthetic-backup-manifest.json')))!==input.manifestSha256)throw new Error('CLOUD_BACKUP_RECEIPT_CHANGED');
  await restoreSyntheticInstallation(input.backup,input.destination);
  const profile=join(input.destination,'license');await validate(input.workspace,input.destination,profile,input.binding);
  const db=await PGliteDatabase.persistent(join(input.destination,'database'));try{if(JSON.stringify(await contents(db))!==JSON.stringify(input.expectedTables))throw new Error('CLOUD_RESTORE_DATA_MISMATCH');}finally{await db.close();}
  return {restoredDataVerified:true,restoredIdentityVerified:true};
}
