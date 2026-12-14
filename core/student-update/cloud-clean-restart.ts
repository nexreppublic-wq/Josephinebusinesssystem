// Isolated Cloud-only candidate. No Authority keys, claims or capacity changes.
// Device-signed NORMAL shutdown proof is not a license or a migration permit.
import {readFile,readdir,lstat,writeFile,rename,mkdir,unlink,rmdir} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {createHash,createPublicKey,verify,randomUUID} from 'node:crypto';
import type {PersistentCloudMaintenanceFence,CloudMaintenanceTicket} from './persistent-cloud-fence.js';
import type {CloudWriterRegistry} from './cloud-writer-registry.js';
import {cloudVolumeBindingSha256,type CloudVolumeBinding} from './cloud-extension-layout.js';
import {noLinks} from './synthetic-scope.js';
type Identity={id:string;public_key:string;prove:(payload:unknown)=>string};
type License={assertIdentity():Identity;assertReady():unknown;refresh(input:{startup:true}):Promise<unknown>};
export type CleanRestartContext={volumeRoot:string;binding:CloudVolumeBinding;registry:CloudWriterRegistry;license:License;coreSha256:string;migrationsSha256:string};
type Entry={path:string;bytes:number;sha256:string};
type Inventory={directories:string[];files:Entry[]};
type Payload={kind:'NEXREP_CLOUD_NORMAL_COLD_START_V1';binding:CloudVolumeBinding;installationId:string;publicKeySha256:string;coreSha256:string;migrationsSha256:string;ticket:CloudMaintenanceTicket;registrySha256:string;inventorySha256:string;nonce:string};
type Receipt={format:1;payload:Payload;inventory:Inventory;signature:string};
const intents=new WeakMap<object,{ctx:CleanRestartContext;epoch:number;id:Identity;used:boolean}>();
const claims=new WeakMap<object,{ctx:CleanRestartContext;directory:string;nonce:string;epoch:number;receiptSha256:string}>();
const permits=new WeakMap<object,{ctx:CleanRestartContext;receipt:Receipt;claim:object;registryResetSha256?:string;used:boolean}>();
const initialPermits=new WeakMap<object,{ctx:CleanRestartContext;ticket:CloudMaintenanceTicket;registrySha256:string;inventorySha256:string;installationId:string;registryResetSha256?:string;used:boolean}>();
export type CloudNormalShutdownIntent=Readonly<{kind:'CLOUD_NORMAL_SHUTDOWN_INTENT'}>;
export type CloudCleanRestartPermit=Readonly<{kind:'CLOUD_CLEAN_RESTART_PERMIT'}>;
function fail(code:string):never{throw Error(code);}
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
function canonical(value:unknown):string{
 if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
 if(typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype)return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical((value as Record<string,unknown>)[k])).join(',')+'}';
 return fail('CLOUD_COLD_RECEIPT_NON_JSON');
}
const hashObject=(value:unknown)=>sha(canonical(value));
const receiptPath=(c:CleanRestartContext)=>join(c.registry.fence.directory,'normal-cold-start-v1.json');
async function boundedJson(path:string,max=4*1024**2):Promise<any>{await noLinks(path);const s=await lstat(path);if(!s.isFile()||s.nlink!==1||s.size>max)fail('CLOUD_COLD_RECEIPT_FILE_INVALID');return JSON.parse(await readFile(path,'utf8'));}
async function state(c:CleanRestartContext){return boundedJson(join(c.registry.fence.directory,'state.json'),262144);}
async function context(c:CleanRestartContext){
 await noLinks(c.volumeRoot);
 if(resolve(c.registry.fence.directory)!==resolve(c.volumeRoot,'upgrade-control')||c.registry.fence.bindingSha256!==cloudVolumeBindingSha256(c.binding))fail('CLOUD_COLD_BINDING_CONFLICT');
 if(!/^[a-f0-9]{64}$/.test(c.coreSha256)||!/^[a-f0-9]{64}$/.test(c.migrationsSha256))fail('CLOUD_COLD_RELEASE_IDENTITY_REQUIRED');
 const marker=await boundedJson(join(c.volumeRoot,'student-volume.json'),16384);
 if(marker.version!==2||marker.state!=='READY'||Object.entries(c.binding).some(([k,v])=>marker[k]!==v))fail('CLOUD_COLD_BINDING_CONFLICT');
 return c.license.assertIdentity();
}
async function inventory(root:string):Promise<Inventory>{
 const files:Entry[]=[],directories:string[]=[];let bytes=0;
 async function walk(dir:string){for(const name of(await readdir(dir)).sort()){
   const file=join(dir,name),rel=relative(root,file).replaceAll('\\','/');
   if(['upgrade-control','tmp','lost+found','license/license.json'].includes(rel))continue;
   await noLinks(file);const before=await lstat(file);
   if(before.isDirectory()){directories.push(rel);await walk(file);continue;}
   if(!before.isFile()||before.nlink!==1||files.length>=50000||(bytes+=before.size)>512*1024**2)fail('CLOUD_COLD_VOLUME_INVENTORY_INVALID');
   const h=createHash('sha256');for await(const chunk of createReadStream(file,{highWaterMark:65536}))h.update(chunk);
   const after=await lstat(file);if(before.ino!==after.ino||before.dev!==after.dev||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)fail('CLOUD_COLD_VOLUME_CHANGED');
   files.push({path:rel,bytes:before.size,sha256:h.digest('hex')});
 }}await walk(root);return {directories,files};
}
// A live coordination transaction holds its lock for milliseconds. A busy
// business (WhatsApp ALL_AI workers) takes leases continuously, so wait for a
// gap instead of failing on the first observation. A lock is never removed.
const COORDINATION_ATTEMPTS=150,COORDINATION_WAIT_MS=20;
const pause=(ms:number)=>new Promise(done=>setTimeout(done,ms));
async function noRecoveryLocks(c:CleanRestartContext,claim?:object){
 let top:string[]=[];
 for(let attempt=0;;attempt++){
   // Serialize behind a LIVE coordination transaction; never remove an old lock.
   await c.registry.fence.maintenancePending();top=await readdir(c.registry.fence.directory);
   if(!top.includes('.coordination-lock')&&!top.some(n=>n.startsWith('pending-')))break;
   if(attempt>=COORDINATION_ATTEMPTS)fail('CLOUD_COLD_COORDINATION_NOT_STABLE');
   await pause(COORDINATION_WAIT_MS);
 }
 if(top.some(n=>n!=='.normal-cold-owner-v1'&&(n.startsWith('.')||n.startsWith('pending-')||!['state.json','writers-v1','normal-cold-start-v1.json'].includes(n)&&!/^normal-cold-start-v1\.json\.used-[a-f0-9]{64}$/.test(n))))fail('CLOUD_COLD_UNKNOWN_CONTROL_STATE');
 if(top.includes('.normal-cold-owner-v1')){
   const held=claim?claims.get(claim):undefined;
   if(!held||held.ctx!==c)fail('CLOUD_COLD_BOOT_ALREADY_CLAIMED');
   const owner=await boundedJson(join(held.directory,'owner.json'),16384);
   if(Object.keys(owner).sort().join()!=='binding,epoch,nonce,pid,receiptSha256'||owner.nonce!==held.nonce||owner.pid!==process.pid||owner.binding!==c.registry.fence.bindingSha256||owner.epoch!==held.epoch||owner.receiptSha256!==held.receiptSha256)fail('CLOUD_COLD_CLAIM_OWNER_CHANGED');
 }
}
async function claimBoot(c:CleanRestartContext,receipt:Receipt){
 const directory=join(c.registry.fence.directory,'.normal-cold-owner-v1'),nonce=randomUUID();
 const epoch=receipt.payload.ticket.epoch,receiptSha256=hashObject(receipt.payload);
 try{await mkdir(directory,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')fail('CLOUD_COLD_BOOT_ALREADY_CLAIMED');throw e;}
 await writeFile(join(directory,'owner.json'),JSON.stringify({nonce,pid:process.pid,binding:c.registry.fence.bindingSha256,epoch,receiptSha256}),{flag:'wx',mode:0o600,flush:true});
 const claim=Object.freeze({kind:'CLOUD_COLD_BOOT_CLAIM'});claims.set(claim,{ctx:c,directory,nonce,epoch,receiptSha256});return claim;
}
async function releaseBoot(c:CleanRestartContext,claim:object){
 await noRecoveryLocks(c,claim);const held=claims.get(claim);if(!held||held.ctx!==c)fail('CLOUD_COLD_CLAIM_OWNER_CHANGED');
 await unlink(join(held.directory,'owner.json'));await rmdir(held.directory);claims.delete(claim);
}
/** Created only in a live RUNNING process before ordinary SIGTERM/SIGINT drain.
 * Cannot bless an already FENCED upgrade, crash, missing writer or failed close. */
export async function prepareNormalCloudShutdown(c:CleanRestartContext):Promise<CloudNormalShutdownIntent>{
 const id=await context(c);await noRecoveryLocks(c);const s=await state(c);
 if(s.state!=='RUNNING'||s.maintenanceId!==null)fail('CLOUD_COLD_NORMAL_SHUTDOWN_REQUIRED');
 await c.registry.assertAllRegistered();
 try{await lstat(receiptPath(c));fail('CLOUD_COLD_UNCONSUMED_RECEIPT');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 const intent=Object.freeze({kind:'CLOUD_NORMAL_SHUTDOWN_INTENT' as const});intents.set(intent,{ctx:c,epoch:s.epoch,id,used:false});return intent;
}
export async function sealNormalCloudShutdown(intent:CloudNormalShutdownIntent){
 const v=intents.get(intent);if(!v||v.used)fail('CLOUD_COLD_INTENT_INVALID');v.used=true;
 const c=v.ctx,id=await context(c);if(id.id!==v.id.id||id.public_key!==v.id.public_key)fail('CLOUD_COLD_IDENTITY_CHANGED');
 await noRecoveryLocks(c);const ticket=await c.registry.currentMaintenanceTicket(),closure=await c.registry.waitAllClosed(ticket);
 if(ticket.epoch!==v.epoch+1)fail('CLOUD_COLD_SHUTDOWN_EPOCH_CHANGED');
 const data=await inventory(c.volumeRoot);
 const payload:Payload={kind:'NEXREP_CLOUD_NORMAL_COLD_START_V1',binding:c.binding,installationId:id.id,publicKeySha256:sha(Buffer.from(id.public_key,'base64')),coreSha256:c.coreSha256,migrationsSha256:c.migrationsSha256,ticket,registrySha256:closure.stateSha256,inventorySha256:hashObject(data),nonce:randomUUID()};
 const signature=id.prove(payload),key=createPublicKey({key:Buffer.from(id.public_key,'base64'),format:'der',type:'spki'});
 if(key.asymmetricKeyType!=='ed25519'||!verify(null,Buffer.from(canonical(payload)),key,Buffer.from(signature,'base64url')))fail('CLOUD_COLD_DEVICE_SIGNATURE_INVALID');
 await writeFile(receiptPath(c),JSON.stringify({format:1,payload,inventory:data,signature}),{flag:'wx',mode:0o600,flush:true});
 return {kind:payload.kind,receiptSha256:hashObject(payload),licenseActivationCalls:0,grantsMigrationOrRestore:false};
}
async function validateReceipt(c:CleanRestartContext,claim?:object):Promise<Receipt>{
 const id=await context(c);await noRecoveryLocks(c,claim);let r:Receipt;
 try{r=await boundedJson(receiptPath(c)) as Receipt;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')fail('CLOUD_COLD_NORMAL_RECEIPT_MISSING');throw error;}
 if(!r||Object.keys(r).sort().join()!=='format,inventory,payload,signature'||r.format!==1||!r.payload||r.payload.kind!=='NEXREP_CLOUD_NORMAL_COLD_START_V1')fail('CLOUD_COLD_RECEIPT_INVALID');
 const p=r.payload;
 if(Object.keys(p).sort().join()!==['kind','binding','installationId','publicKeySha256','coreSha256','migrationsSha256','ticket','registrySha256','inventorySha256','nonce'].sort().join()||p.installationId!==id.id||p.publicKeySha256!==sha(Buffer.from(id.public_key,'base64'))||canonical(p.binding)!==canonical(c.binding)||p.coreSha256!==c.coreSha256||p.migrationsSha256!==c.migrationsSha256||p.inventorySha256!==hashObject(r.inventory))fail('CLOUD_COLD_RECEIPT_CONFLICT');
 const key=createPublicKey({key:Buffer.from(id.public_key,'base64'),format:'der',type:'spki'});
 if(key.asymmetricKeyType!=='ed25519'||!verify(null,Buffer.from(canonical(p)),key,Buffer.from(r.signature,'base64url')))fail('CLOUD_COLD_DEVICE_SIGNATURE_INVALID');
 const ticket=await c.registry.currentMaintenanceTicket(),closure=await c.registry.waitAllClosed(ticket);
 if(canonical(ticket)!==canonical(p.ticket)||closure.stateSha256!==p.registrySha256||hashObject(await inventory(c.volumeRoot))!==p.inventorySha256)fail('CLOUD_COLD_STATE_OR_DATA_CHANGED');
 return r;
}

/** One narrowly-scoped recovery for a first business start which completed the
 * database/control-plane initialization, then fenced and closed every declared
 * writer before the Dashboard was ever admitted. It is not an unclean-restart
 * bypass: a prior business-ready marker, any normal receipt, a non-first epoch,
 * an open/failed writer, changed data, changed Owner/installation binding or an
 * unknown control artifact remains fail closed. */
export async function prepareVerifiedInitialCloudRecovery(c:CleanRestartContext,input:{ownerInstallationId:string;businessReady:boolean;verifyStorage:()=>Promise<void>}){
 if(input.businessReady)fail('CLOUD_INITIAL_RECOVERY_AFTER_BUSINESS_READY_FORBIDDEN');
 const id=await context(c);if(id.id!==input.ownerInstallationId)fail('CLOUD_INITIAL_RECOVERY_OWNER_LICENSE_BINDING_MISMATCH');
 await noRecoveryLocks(c);const top=await readdir(c.registry.fence.directory);
 if(top.some(name=>name==='normal-cold-start-v1.json'||/^normal-cold-start-v1\.json\.used-/.test(name)))fail('CLOUD_INITIAL_RECOVERY_NORMAL_RECEIPT_CONFLICT');
 let current=await state(c);
 if(current.state!=='FENCED'||current.epoch!==1||current.maintenanceId===null||current.leases.length)fail('CLOUD_INITIAL_RECOVERY_STATE_INVALID');
 let ticket=await c.registry.currentMaintenanceTicket(),closure=await c.registry.waitAllClosed(ticket);
 if(ticket.epoch!==1||closure.names.length!==c.registry.inventory.length)fail('CLOUD_INITIAL_RECOVERY_WRITERS_INVALID');
 // Storage verification needs an online-verified License in this new process,
 // so the single startup refresh runs after every local identity/lock check
 // (same order as the interrupted-shutdown resume). It must change nothing.
 const beforeRefresh={ticket,registrySha256:closure.stateSha256,inventorySha256:hashObject(await inventory(c.volumeRoot))};
 await c.license.refresh({startup:true});c.license.assertReady();
 if((await context(c)).id!==id.id)fail('CLOUD_INITIAL_RECOVERY_IDENTITY_CHANGED');
 const refreshedTicket=await c.registry.currentMaintenanceTicket(),refreshedClosure=await c.registry.waitAllClosed(refreshedTicket);
 if(canonical(refreshedTicket)!==canonical(beforeRefresh.ticket)||refreshedClosure.stateSha256!==beforeRefresh.registrySha256||hashObject(await inventory(c.volumeRoot))!==beforeRefresh.inventorySha256)fail('CLOUD_INITIAL_RECOVERY_STATE_OR_DATA_CHANGED');
 await input.verifyStorage();
 current=await state(c);ticket=await c.registry.currentMaintenanceTicket();closure=await c.registry.waitAllClosed(ticket);
 if(current.state!=='FENCED'||current.epoch!==1||current.maintenanceId!==ticket.maintenanceId||current.leases.length||ticket.epoch!==1||canonical(ticket)!==canonical(beforeRefresh.ticket))fail('CLOUD_INITIAL_RECOVERY_STATE_CHANGED');
 const inventorySha256=hashObject(await inventory(c.volumeRoot)),registrySha256=closure.stateSha256;
 const permit=Object.freeze({kind:'CLOUD_INITIAL_BUSINESS_RECOVERY_PERMIT'});initialPermits.set(permit,{ctx:c,ticket,registrySha256,inventorySha256,installationId:id.id,used:false});return permit;
}

function initialPermitValue(p:object){const value=initialPermits.get(p);if(!value||value.used)fail('CLOUD_INITIAL_RECOVERY_PERMIT_INVALID_OR_USED');return value;}
export async function inspectInitialCloudRecovery(p:object,r:CloudWriterRegistry){
 const v=initialPermitValue(p);if(v.ctx.registry!==r)fail('CLOUD_INITIAL_RECOVERY_PERMIT_BINDING_CONFLICT');v.ctx.license.assertReady();
 const id=await context(v.ctx),ticket=await r.currentMaintenanceTicket(),closure=await r.waitAllClosed(ticket);
 if(id.id!==v.installationId||canonical(ticket)!==canonical(v.ticket)||closure.stateSha256!==v.registrySha256||hashObject(await inventory(v.ctx.volumeRoot))!==v.inventorySha256)fail('CLOUD_INITIAL_RECOVERY_STATE_OR_DATA_CHANGED');
 return{ticket:v.ticket,registrySha256:v.registrySha256};
}
export function sealInitialCloudRegistryReset(p:object,r:CloudWriterRegistry,sha256:string){const v=initialPermitValue(p);if(v.ctx.registry!==r||v.registryResetSha256)fail('CLOUD_INITIAL_RECOVERY_PERMIT_BINDING_CONFLICT');v.registryResetSha256=sha256;}
export async function takeInitialCloudFencePermit(p:object,f:PersistentCloudMaintenanceFence){
 const v=initialPermitValue(p);if(v.ctx.registry.fence!==f||!v.registryResetSha256)fail('CLOUD_INITIAL_RECOVERY_PERMIT_BINDING_CONFLICT');
 v.ctx.license.assertReady();const id=await context(v.ctx);await noRecoveryLocks(v.ctx);
 const registry=await readFile(join(v.ctx.registry.directory,'state.json'),'utf8');
 if(id.id!==v.installationId||sha(registry)!==v.registryResetSha256||hashObject(await inventory(v.ctx.volumeRoot))!==v.inventorySha256)fail('CLOUD_INITIAL_RECOVERY_STATE_OR_DATA_CHANGED');
 v.used=true;return v.ticket;
}
/** A deliberate Owner TEST backup may already have closed and sealed the same
 * runtime. Stop can honor that exact receipt; it cannot bless unknown maintenance. */
export async function isNormalCloudShutdownSealed(c:CleanRestartContext){
 await noRecoveryLocks(c);const s=await state(c);if(s.state==='RUNNING')return false;
 if(s.state!=='FENCED')fail('CLOUD_COLD_UNKNOWN_CONTROL_STATE');await validateReceipt(c);return true;
}
/** One existing startup proof-refresh only, after authenticated cold state, while
 * business remains FENCED. Invalid/expired/revoked Authority result cannot resume.
 * No OTP, activation, identity replacement, schema execution or fallback. */
export async function resumeVerifiedNormalCloudBoot(c:CleanRestartContext){
 await noRecoveryLocks(c);const s=await state(c);if(s.state==='RUNNING')return false;if(s.state!=='FENCED')fail('CLOUD_COLD_UNKNOWN_CONTROL_STATE');
 const receipt=await validateReceipt(c);
 const claim=await claimBoot(c,receipt);let refreshStarted=false;
 try{
   await validateReceipt(c,claim);
   refreshStarted=true;await c.license.refresh({startup:true});c.license.assertReady();
   await validateReceipt(c,claim); // Only license.json normal signed-proof refresh is excluded.
   const permit=Object.freeze({kind:'CLOUD_CLEAN_RESTART_PERMIT' as const});permits.set(permit,{ctx:c,receipt,claim,used:false});
   await c.registry.resumeVerifiedNormalCloudRestart(permit);
   await rename(receiptPath(c),receiptPath(c)+'.used-'+hashObject(receipt.payload));
   await releaseBoot(c,claim);return true;
 }catch(error){
   // Never release after a dispatched refresh: a timeout or partial server-side
   // success is not permission to replay the request on a later boot.
   if(!refreshStarted)try{const ticket=await c.registry.currentMaintenanceTicket(),closed=await c.registry.waitAllClosed(ticket);
     if(canonical(ticket)===canonical(receipt.payload.ticket)&&closed.stateSha256===receipt.payload.registrySha256)await releaseBoot(c,claim);
   }catch{/* Never steal or erase an unknown/partially committed claim. */}
   throw error;
 }
}
function permitValue(p:CloudCleanRestartPermit){const value=permits.get(p);if(!value||value.used)fail('CLOUD_COLD_PERMIT_INVALID_OR_USED');return value;}
export async function inspectNormalCloudRestart(p:CloudCleanRestartPermit,r:CloudWriterRegistry){
 const v=permitValue(p);if(v.ctx.registry!==r)fail('CLOUD_COLD_PERMIT_BINDING_CONFLICT');v.ctx.license.assertReady();
 await validateReceipt(v.ctx,v.claim);return {ticket:v.receipt.payload.ticket,registrySha256:v.receipt.payload.registrySha256};
}
export function sealNormalCloudRegistryReset(p:CloudCleanRestartPermit,r:CloudWriterRegistry,sha256:string){
 const v=permitValue(p);if(v.ctx.registry!==r||v.registryResetSha256)fail('CLOUD_COLD_PERMIT_BINDING_CONFLICT');v.registryResetSha256=sha256;
}
export async function takeNormalCloudFencePermit(p:CloudCleanRestartPermit,f:PersistentCloudMaintenanceFence){
 const v=permitValue(p);if(v.ctx.registry.fence!==f||!v.registryResetSha256)fail('CLOUD_COLD_PERMIT_BINDING_CONFLICT');
 v.ctx.license.assertReady();await context(v.ctx);await noRecoveryLocks(v.ctx,v.claim);
 const registry=await readFile(join(v.ctx.registry.directory,'state.json'),'utf8');
 if(sha(registry)!==v.registryResetSha256||hashObject(await inventory(v.ctx.volumeRoot))!==v.receipt.payload.inventorySha256)fail('CLOUD_COLD_STATE_OR_DATA_CHANGED');
 v.used=true;return v.receipt.payload.ticket;
}

/* ---- Business-ready interrupted shutdown (v2.3.3 P2) ----------------------
 * A Volume that already opened the Dashboard can be left without a normal
 * shutdown receipt when the shutdown itself is cut off: SIGKILL after the
 * Railway drain window, the 25 s stop deadline, a drain/close timeout, a seal
 * failure, or a hard crash while RUNNING. None of these rewrite business data;
 * they only stop between "fence" and "receipt". This path resumes such a
 * Volume. It never applies before the business-ready marker (the first-start
 * path above stays unchanged), and it keeps every identity check:
 * Volume marker READY + Project/Environment/Service/volumeId binding, the
 * installation identity equal to the Owner binding, no live lock, no
 * unknown control file, storage re-verified (0001-0034 + Booking baseline),
 * one ordinary License startup refresh (no OTP, no activation, no seat).
 * Leases and writer slots left by the dead process are cleared: Railway runs
 * one replica and the previous container has exited before this one starts. */
export type CloudInterruptedResumeFrom='FENCED'|'RUNNING'|'CLAIMED';
export type CloudInterruptedResumePermit=Readonly<{kind:'CLOUD_INTERRUPTED_BUSINESS_RESUME_PERMIT';from:CloudInterruptedResumeFrom}>;
type InterruptedControl={listing:string;receiptSha256:string|null;claim:boolean};
const interruptedPermits=new WeakMap<object,{ctx:CleanRestartContext;ticket:CloudMaintenanceTicket;fenceStateSha256:string;registrySha256:string;control:InterruptedControl;installationId:string;registryResetSha256?:string;used:boolean}>();
const usedReceipt=/^normal-cold-start-v1\.json\.used-[a-f0-9]{64}$/;
const fenceStatePath=(c:CleanRestartContext)=>join(c.registry.fence.directory,'state.json');
const registryStatePath=(c:CleanRestartContext)=>join(c.registry.directory,'state.json');
const claimPath=(c:CleanRestartContext)=>join(c.registry.fence.directory,'.normal-cold-owner-v1');
async function fileSha(path:string,max:number){await noLinks(path);const s=await lstat(path);if(!s.isFile()||s.nlink!==1||s.size>max)fail('CLOUD_COLD_RECEIPT_FILE_INVALID');return sha(await readFile(path));}
/** Waits out a live transaction; a lock that stays (dead owner) fails closed. */
async function interruptedControl(c:CleanRestartContext):Promise<InterruptedControl>{
 let top:string[]=[],writers:string[]=[];
 for(let attempt=0;;attempt++){
   await c.registry.fence.maintenancePending(); // An unowned or malformed lock throws here.
   top=(await readdir(c.registry.fence.directory)).sort();writers=(await readdir(c.registry.directory)).sort();
   const busy=top.includes('.coordination-lock')||top.some(n=>n.startsWith('pending-'))||writers.includes('.writer-lock')||writers.some(n=>n.startsWith('pending-'));
   if(!busy)break;
   if(attempt>=COORDINATION_ATTEMPTS)fail('CLOUD_INTERRUPTED_RESUME_LOCK_PRESENT');
   await pause(COORDINATION_WAIT_MS);
 }
 if(writers.join()!=='state.json'||top.some(n=>!['state.json','writers-v1','normal-cold-start-v1.json','.normal-cold-owner-v1'].includes(n)&&!usedReceipt.test(n)))fail('CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE');
 let receiptSha256:string|null=null;
 if(top.includes('normal-cold-start-v1.json')){
   const r=await boundedJson(receiptPath(c));
   if(!r||typeof r!=='object'||!r.payload||r.payload.kind!=='NEXREP_CLOUD_NORMAL_COLD_START_V1'||canonical(r.payload.binding)!==canonical(c.binding))fail('CLOUD_INTERRUPTED_RESUME_RECEIPT_CONFLICT');
   receiptSha256=hashObject(r.payload);
   if(top.includes('normal-cold-start-v1.json.used-'+receiptSha256))fail('CLOUD_INTERRUPTED_RESUME_RECEIPT_CONFLICT');
 }
 const claim=top.includes('.normal-cold-owner-v1');
 if(claim){
   // A boot claim whose process died after dispatching the License refresh.
   // It must belong to this exact Volume binding and to the receipt it claimed.
   await noLinks(claimPath(c));if((await readdir(claimPath(c))).join()!=='owner.json')fail('CLOUD_INTERRUPTED_RESUME_CLAIM_CONFLICT');
   const owner=await boundedJson(join(claimPath(c),'owner.json'),16384);
   if(!owner||Object.keys(owner).sort().join()!=='binding,epoch,nonce,pid,receiptSha256'||owner.binding!==c.registry.fence.bindingSha256||typeof owner.receiptSha256!=='string'||!/^[a-f0-9]{64}$/.test(owner.receiptSha256)
     ||owner.receiptSha256!==receiptSha256&&!top.includes('normal-cold-start-v1.json.used-'+owner.receiptSha256))fail('CLOUD_INTERRUPTED_RESUME_CLAIM_CONFLICT');
 }
 return {listing:top.join('/')+'|'+writers.join('/'),receiptSha256,claim};
}
function processAlive(pid:number){try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code==='EPERM';}}
/** Business-ready boot only, before this process opens any transaction: a
 * coordination/writer lock or uncommitted pending-<uuid>.json left by the
 * previous container (killed inside a millisecond transaction) is removed.
 * Two phases: (1) read-only inventory of the whole control tree against an
 * exact allowlist (names, types, binding, lock owners); (2) only if every check
 * passes and no lock belongs to a LIVE process, the planned residue is removed.
 * Any unknown entry, invalid pending name or live lock leaves the tree byte-
 * for-byte unchanged. pending-*.json is never the committed state (state.json
 * is replaced by an atomic rename), so removing it cannot change any record. */
const pendingName=/^pending-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/;
async function controlEntry(path:string,kind:'file'|'directory'){
 await noLinks(path);const s=await lstat(path);
 if(kind==='file'?!s.isFile()||s.nlink!==1:!s.isDirectory())fail('CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE');
}
async function planControlResidue(fence:string,bindingSha256:string){
 const writers=join(fence,'writers-v1'),locks:{path:string;owner:boolean}[]=[],pending:string[]=[];let live=false;
 await controlEntry(fence,'directory');
 const top=(await readdir(fence)).sort();
 for(const name of top){
   const path=join(fence,name);
   if(name==='state.json'||name==='normal-cold-start-v1.json'||usedReceipt.test(name))await controlEntry(path,'file');
   else if(name==='writers-v1'||name==='.normal-cold-owner-v1')await controlEntry(path,'directory');
   else if(name==='.coordination-lock'){await controlEntry(path,'directory');locks.push({path,owner:false});}
   else if(pendingName.test(name)){await controlEntry(path,'file');pending.push(path);}
   else fail('CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE');
 }
 if(!top.includes('state.json')||!top.includes('writers-v1'))fail('CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE');
 const inner=(await readdir(writers)).sort();
 for(const name of inner){
   const path=join(writers,name);
   if(name==='state.json')await controlEntry(path,'file');
   else if(name==='.writer-lock'){await controlEntry(path,'directory');locks.push({path,owner:false});}
   else if(pendingName.test(name)){await controlEntry(path,'file');pending.push(path);}
   else fail('CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE');
 }
 if(!inner.includes('state.json'))fail('CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE');
 const fenceState=await boundedJson(join(fence,'state.json'),262144),registry=await boundedJson(join(writers,'state.json'),65536);
 if(fenceState?.bindingSha256!==bindingSha256||registry?.binding!==bindingSha256)fail('CLOUD_COLD_BINDING_CONFLICT');
 for(const lock of locks){
   const entries=await readdir(lock.path);
   if(entries.some(n=>n!=='owner.json'))fail('CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE');
   if(!entries.length)continue;
   const ownerPath=join(lock.path,'owner.json');await controlEntry(ownerPath,'file');lock.owner=true;
   let owner:{nonce?:unknown;pid?:unknown}|undefined;
   try{owner=JSON.parse(await readFile(ownerPath,'utf8'));}catch{owner=undefined;} // Torn write of a killed process.
   if(owner===undefined)continue;
   if(!owner||typeof owner!=='object'||Object.keys(owner).sort().join()!=='nonce,pid'||typeof owner.pid!=='number'||!Number.isInteger(owner.pid)||owner.pid<=0)fail('CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE');
   if(owner.pid!==process.pid&&processAlive(owner.pid))live=true;
 }
 return {locks,pending,live};
}
export async function clearDeadCloudControlResidue(input:{volumeRoot:string;bindingSha256:string}){
 const fence=join(input.volumeRoot,'upgrade-control');let plan:Awaited<ReturnType<typeof planControlResidue>>;
 for(let attempt=0;;attempt++){
   plan=await planControlResidue(fence,input.bindingSha256); // Phase 1: read only.
   if(!plan.live)break;
   if(attempt>=COORDINATION_ATTEMPTS)fail('CLOUD_INTERRUPTED_RESUME_LOCK_PRESENT');
   await pause(COORDINATION_WAIT_MS);
 }
 const cleared:string[]=[];const name=(p:string)=>relative(input.volumeRoot,p).replaceAll('\\','/');
 // Phase 2: every check passed; remove exactly the planned residue.
 for(const path of plan.pending){await unlink(path);cleared.push(name(path));}
 for(const lock of plan.locks){if(lock.owner)await unlink(join(lock.path,'owner.json'));await rmdir(lock.path);cleared.push(name(lock.path));}
 return cleared;
}
/** True only for a RUNNING Volume that still carries a dead process's leases,
 * writer slots, receipt or boot claim (hard crash or kill before the fence). */
export async function inspectCloudCrashResidue(c:CleanRestartContext){
 // Read-only observation at startup; the resume path re-checks locks itself.
 const s=await state(c);if(s.state!=='RUNNING')return false;
 const top=await readdir(c.registry.fence.directory);
 if(s.leases.length||top.includes('normal-cold-start-v1.json')||top.includes('.normal-cold-owner-v1'))return true;
 const registry=await boundedJson(registryStatePath(c),65536);
 return !Array.isArray(registry?.slots)||registry.slots.some((slot:{status?:unknown})=>slot?.status!=='EXPECTED');
}
async function interruptedSnapshot(c:CleanRestartContext){
 const control=await interruptedControl(c),s=await state(c);
 if(s.state!=='FENCED'||s.maintenanceId===null||!(s.epoch>=1))fail('CLOUD_INTERRUPTED_RESUME_STATE_INVALID');
 const ticket=await c.registry.currentMaintenanceTicket();
 return {control,ticket,fenceStateSha256:await fileSha(fenceStatePath(c),262144),registrySha256:await fileSha(registryStatePath(c),65536)};
}
export async function prepareVerifiedInterruptedBusinessResume(c:CleanRestartContext,input:{ownerInstallationId:string;businessReady:boolean;from:CloudInterruptedResumeFrom;verifyStorage:()=>Promise<void>}):Promise<CloudInterruptedResumePermit>{
 if(input.businessReady!==true)fail('CLOUD_INTERRUPTED_RESUME_REQUIRES_BUSINESS_READY');
 if(!['FENCED','RUNNING','CLAIMED'].includes(input.from))fail('CLOUD_INTERRUPTED_RESUME_STATE_INVALID');
 const id=await context(c);if(id.id!==input.ownerInstallationId)fail('CLOUD_INTERRUPTED_RESUME_OWNER_LICENSE_BINDING_MISMATCH');
 await interruptedControl(c);
 const current=await state(c);
 if(current.state==='RUNNING'){
   // Hard crash residue: fence first, so no business write can start while
   // the Volume is checked. If a later check fails it stays FENCED (fail closed).
   if(input.from!=='RUNNING'||!await inspectCloudCrashResidue(c))fail('CLOUD_INTERRUPTED_RESUME_NOT_REQUIRED');
   await c.registry.fence.beginMaintenance();
 }else if(input.from==='RUNNING')fail('CLOUD_INTERRUPTED_RESUME_STATE_INVALID');
 const before=await interruptedSnapshot(c);
 if(input.from==='FENCED'&&(before.control.receiptSha256!==null||before.control.claim))fail('CLOUD_INTERRUPTED_RESUME_RECEIPT_CONFLICT');
 if(input.from==='CLAIMED'&&!before.control.claim)fail('CLOUD_INTERRUPTED_RESUME_CLAIM_CONFLICT');
 // Storage verification needs an online-verified License in this new process,
 // so the single startup refresh runs after every local identity/lock check.
 await c.license.refresh({startup:true});c.license.assertReady();
 if((await context(c)).id!==id.id)fail('CLOUD_INTERRUPTED_RESUME_IDENTITY_CHANGED');
 const refreshed=await interruptedSnapshot(c);
 if(canonical(refreshed)!==canonical(before))fail('CLOUD_INTERRUPTED_RESUME_STATE_CHANGED');
 await input.verifyStorage();
 const final=await interruptedSnapshot(c);
 if(canonical(final)!==canonical(before))fail('CLOUD_INTERRUPTED_RESUME_STATE_CHANGED');
 const permit=Object.freeze({kind:'CLOUD_INTERRUPTED_BUSINESS_RESUME_PERMIT' as const,from:input.from});
 interruptedPermits.set(permit,{ctx:c,ticket:final.ticket,fenceStateSha256:final.fenceStateSha256,registrySha256:final.registrySha256,control:final.control,installationId:id.id,used:false});return permit;
}
function interruptedValue(p:object){const value=interruptedPermits.get(p);if(!value||value.used)fail('CLOUD_INTERRUPTED_RESUME_PERMIT_INVALID_OR_USED');return value;}
async function assertInterruptedUnchanged(v:NonNullable<ReturnType<typeof interruptedPermits.get>>,registrySha256:string){
 v.ctx.license.assertReady();const id=await context(v.ctx);
 const now=await interruptedSnapshot(v.ctx);
 if(id.id!==v.installationId||canonical(now.ticket)!==canonical(v.ticket)||now.fenceStateSha256!==v.fenceStateSha256||now.registrySha256!==registrySha256)fail('CLOUD_INTERRUPTED_RESUME_STATE_CHANGED');
 return now;
}
export async function inspectInterruptedBusinessResume(p:object,r:CloudWriterRegistry){
 const v=interruptedValue(p);if(v.ctx.registry!==r||v.registryResetSha256)fail('CLOUD_INTERRUPTED_RESUME_PERMIT_BINDING_CONFLICT');
 const now=await assertInterruptedUnchanged(v,v.registrySha256);
 if(canonical(now.control)!==canonical(v.control))fail('CLOUD_INTERRUPTED_RESUME_STATE_CHANGED');
 return {ticket:v.ticket,registrySha256:v.registrySha256};
}
export function sealInterruptedRegistryReset(p:object,r:CloudWriterRegistry,sha256:string){const v=interruptedValue(p);if(v.ctx.registry!==r||v.registryResetSha256)fail('CLOUD_INTERRUPTED_RESUME_PERMIT_BINDING_CONFLICT');v.registryResetSha256=sha256;}
/** Retires the dead boot's receipt (renamed, kept) and its claim, so the next
 * normal shutdown can seal a fresh receipt. Business data is not touched. */
export async function retireInterruptedColdArtifacts(p:object,r:CloudWriterRegistry){
 const v=interruptedValue(p);if(v.ctx.registry!==r||!v.registryResetSha256)fail('CLOUD_INTERRUPTED_RESUME_PERMIT_BINDING_CONFLICT');
 await assertInterruptedUnchanged(v,v.registryResetSha256);
 if(v.control.receiptSha256){const target=receiptPath(v.ctx)+'.used-'+v.control.receiptSha256;try{await lstat(target);fail('CLOUD_INTERRUPTED_RESUME_RECEIPT_CONFLICT');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}await rename(receiptPath(v.ctx),target);}
 if(v.control.claim){await unlink(join(claimPath(v.ctx),'owner.json'));await rmdir(claimPath(v.ctx));}
}
export async function takeInterruptedFencePermit(p:object,f:PersistentCloudMaintenanceFence){
 const v=interruptedValue(p);if(v.ctx.registry.fence!==f||!v.registryResetSha256)fail('CLOUD_INTERRUPTED_RESUME_PERMIT_BINDING_CONFLICT');
 const now=await assertInterruptedUnchanged(v,v.registryResetSha256);
 if(now.control.receiptSha256!==null||now.control.claim)fail('CLOUD_INTERRUPTED_RESUME_RECEIPT_CONFLICT');
 v.used=true;return v.ticket;
}
