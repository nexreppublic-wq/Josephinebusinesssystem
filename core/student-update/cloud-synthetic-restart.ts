import {readFile,writeFile,lstat,readdir} from 'node:fs/promises';import {resolve,join,relative} from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';
import {assertSyntheticIdentityScope,ownedPath,noLinks} from './synthetic-scope.js';
import {inspectCloudExtensionLayout,cloudVolumeBindingSha256,type CloudVolumeBinding} from './cloud-extension-layout.js';
import {verifyCloudStartupSchema,type CloudReleaseMigration} from './cloud-startup-schema.js';
import type {CloudWriterRegistry} from './cloud-writer-registry.js';
import type {PersistentCloudMaintenanceFence,CloudMaintenanceTicket} from './persistent-cloud-fence.js';
const hash=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';
type Input={workspace:string;volumeRoot:string;syntheticProfile:string;binding:CloudVolumeBinding;registry:CloudWriterRegistry;migrations:readonly CloudReleaseMigration[]};
async function snapshot(input:Input){
  const scope=await assertSyntheticIdentityScope(input.workspace,input.syntheticProfile),root=ownedPath(scope.workspace,input.volumeRoot);
  if(resolve(input.syntheticProfile)!==join(root,'license')||resolve(input.registry.fence.directory)!==join(root,'upgrade-control')||input.registry.fence.bindingSha256!==cloudVolumeBindingSha256(input.binding))throw new Error('CLOUD_SYNTHETIC_RESTART_BINDING_REQUIRED');
  await noLinks(root);const marker=JSON.parse(await readFile(join(root,'.nexrep-synthetic-fixture.json'),'utf8'));
  if(marker.syntheticOnly!==true||marker.fixtureId!==scope.fixtureId||marker.writerStopped!==true)throw new Error('SYNTHETIC_CLOSED_VOLUME_REQUIRED');
  const layout=await inspectCloudExtensionLayout(root,input.binding),files:{path:string;sha256:string}[]=[];
  async function walk(dir:string){for(const name of (await readdir(dir)).sort()){const path=join(dir,name),rel=relative(root,path).replaceAll('\\','/');if(['database','tmp','upgrade-control'].includes(rel))continue;await noLinks(path);const s=await lstat(path);if(s.isDirectory())await walk(path);else{if(!s.isFile())throw new Error('CLOUD_RESTART_FILE_INVALID');files.push({path:rel,sha256:hash(await readFile(path))});}}}
  await walk(root);
  const database=await PGliteDatabase.persistent(join(root,'database'));let tables:{name:string;sha256:string}[]=[];
  try{
    const ids=(await database.query<{id:string}>('SELECT id FROM nexrep_synthetic_cloud_scope')).rows;
    if(ids.length!==1||ids[0]?.id!==scope.fixtureId)throw new Error('SYNTHETIC_DATABASE_ATTESTATION_REQUIRED');
    await verifyCloudStartupSchema(database,input.migrations);
    tables=await database.transaction(async tx=>{await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');const names=(await tx.query<{table_name:string}>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name")).rows;const out=[];for(const {table_name:name} of names){const rows=(await tx.query(`SELECT row_to_json(t)::text AS row FROM ${quote(name)} t ORDER BY row_to_json(t)::text`)).rows;out.push({name,sha256:hash(JSON.stringify(rows))});}return out;});
  }finally{await database.close();}
  return {fixtureId:scope.fixtureId,binding:input.binding,mappingSha256:layout.mappingSha256,files,tables,migrations:input.migrations.map(m=>({id:m.id,sha256:hash(m.sql)}))};
}
export async function captureSyntheticCloudRestart(input:Input){
  const ticket=await input.registry.currentMaintenanceTicket(),closure=await input.registry.waitAllClosed(ticket);
  input.registry.fence.license.assertReady();const content=await snapshot(input),receipt={kind:'SYNTHETIC_CLEAN_RESTART_V1',ticket,registrySha256:closure.stateSha256,content};
  const path=join(input.workspace,'synthetic-clean-restart-'+randomUUID()+'.json'),bytes=JSON.stringify(receipt);
  await writeFile(path,bytes,{flag:'wx',mode:0o600});return {path,sha256:hash(bytes)};
}
export type SyntheticCloudRestartPermit=Readonly<{kind:'SYNTHETIC_CLEAN_RESTART_PERMIT'}>;
type PrivatePermit={input:Input;ticket:CloudMaintenanceTicket;registrySha256:string;content:unknown;preparedSha256?:string;used:boolean};
const permits=new WeakMap<object,PrivatePermit>();
function get(permit:SyntheticCloudRestartPermit){const p=permits.get(permit);if(!p||p.used)throw new Error('CLOUD_RESTART_PERMIT_INVALID_OR_USED');return p;}
export async function verifySyntheticCloudRestart(input:Input&{receiptPath:string;receiptSha256:string}):Promise<SyntheticCloudRestartPermit>{
  const path=ownedPath(input.workspace,input.receiptPath);await noLinks(path);const bytes=await readFile(path);
  if(hash(bytes)!==input.receiptSha256)throw new Error('CLOUD_RESTART_RECEIPT_CHANGED');
  const receipt=JSON.parse(bytes.toString()),ticket=await input.registry.currentMaintenanceTicket(),closure=await input.registry.waitAllClosed(ticket);
  if(receipt.kind!=='SYNTHETIC_CLEAN_RESTART_V1'||JSON.stringify(receipt.ticket)!==JSON.stringify(ticket)||receipt.registrySha256!==closure.stateSha256||JSON.stringify(receipt.content)!==JSON.stringify(await snapshot(input)))throw new Error('CLOUD_RESTART_INTEGRITY_CONFLICT');
  const permit=Object.freeze({kind:'SYNTHETIC_CLEAN_RESTART_PERMIT' as const});permits.set(permit,{input,ticket,registrySha256:closure.stateSha256,content:receipt.content,used:false});return permit;
}
/** Internal two-phase handshake. A JSON copy cannot acquire this capability. */
export async function inspectSyntheticRestartPermit(permit:SyntheticCloudRestartPermit,registry:CloudWriterRegistry){const p=get(permit);if(p.input.registry!==registry||JSON.stringify(await snapshot(p.input))!==JSON.stringify(p.content))throw new Error('CLOUD_RESTART_INTEGRITY_CONFLICT');return {ticket:p.ticket,registrySha256:p.registrySha256};}
export function sealPreparedSyntheticRestart(permit:SyntheticCloudRestartPermit,registry:CloudWriterRegistry,sha256:string){const p=get(permit);if(p.input.registry!==registry||p.preparedSha256)throw new Error('CLOUD_RESTART_PREPARATION_CONFLICT');p.preparedSha256=sha256;}
export async function takePreparedSyntheticRestart(permit:SyntheticCloudRestartPermit,fence:PersistentCloudMaintenanceFence){const p=get(permit);
  if(p.input.registry.fence!==fence||!p.preparedSha256)throw new Error('CLOUD_RESTART_PREPARATION_REQUIRED');
  if(hash(await readFile(join(p.input.registry.directory,'state.json')))!==p.preparedSha256||JSON.stringify(await snapshot(p.input))!==JSON.stringify(p.content))throw new Error('CLOUD_RESTART_INTEGRITY_CONFLICT');
  fence.license.assertReady();p.used=true;return p.ticket;
}
