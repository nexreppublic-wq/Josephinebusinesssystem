import {inspectInitialCloudRecovery,inspectInterruptedBusinessResume,inspectNormalCloudRestart,retireInterruptedColdArtifacts,sealInitialCloudRegistryReset,sealInterruptedRegistryReset,sealNormalCloudRegistryReset,type CloudCleanRestartPermit,type CloudInterruptedResumePermit} from './cloud-clean-restart.js';
import {mkdir,open,readFile,rename,lstat,unlink,rmdir} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {z} from 'zod';
import {PersistentCloudMaintenanceFence,type CloudMaintenanceTicket} from './persistent-cloud-fence.js';
import {inspectSyntheticRestartPermit,sealPreparedSyntheticRestart,type SyntheticCloudRestartPermit} from './cloud-synthetic-restart.js';
const Name=z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const Slot=z.object({name:Name,status:z.enum(['EXPECTED','OPEN','CLOSED','FAILED']),nonce:z.string().uuid().nullable(),pid:z.number().int().positive().nullable(),closedEpoch:z.number().int().positive().nullable(),closedMaintenanceId:z.string().uuid().nullable()}).strict().superRefine((s,c)=>{
  if(s.status==='EXPECTED'?(s.nonce!==null||s.pid!==null):(!s.nonce||!s.pid))c.addIssue({code:'custom',message:'WRITER_OWNER_INVALID'});
  if(s.status==='CLOSED'?!s.closedEpoch||!s.closedMaintenanceId:s.closedEpoch!==null||s.closedMaintenanceId!==null)c.addIssue({code:'custom',message:'WRITER_EPOCH_INVALID'});
});
const State=z.object({format:z.literal(1),binding:z.string().regex(/^[a-f0-9]{64}$/),inventory:z.string().regex(/^[a-f0-9]{64}$/),slots:z.array(Slot).min(1).max(32)}).strict();
type RegistryState=z.infer<typeof State>;
export interface CloudWriterClosePort {pause():Promise<void>;close():Promise<void>;assertClosed():Promise<void>}
type Owned={nonce:string;port:CloudWriterClosePort;active:number;closing:boolean;closed:boolean;failed:boolean};
const hash=(x:string)=>createHash('sha256').update(x).digest('hex');
function names(input:readonly string[]){const n=input.map(x=>Name.parse(x)).sort();if(!n.length||n.length>32||new Set(n).size!==n.length)throw new Error('CLOUD_WRITER_INVENTORY_INVALID');return n;}
async function noLinks(p:string){for(let q=resolve(p);;){if((await lstat(q)).isSymbolicLink())throw new Error('CLOUD_WRITER_REGISTRY_LINK');const parent=dirname(q);if(parent===q)break;q=parent;}}
async function json(p:string){const s=await lstat(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>65536)throw new Error('CLOUD_WRITER_REGISTRY_INVALID');return JSON.parse(await readFile(p,'utf8'));}
async function bounded<T>(work:Promise<T>,ms:number){let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('CLOUD_WRITER_CLOSE_TIMEOUT')),ms);})]);}finally{if(timer)clearTimeout(timer);}}
/** Durable declared-writer protocol. A CLOSED slot is written only by its live
 * owner after pause, operation drain, actual close and a closed-state assertion.
 * Missing/crashed/failed writers never become CLOSED by age or PID inference.
 * This proves the declared set only: it NEVER grants production backup/migration
 * or overrides D22's persistent coordinator restoration block. */
export class CloudWriterRegistry {
  readonly #owned=new Map<string,Owned>();
  private constructor(readonly fence:PersistentCloudMaintenanceFence,readonly inventory:readonly string[],readonly directory:string){}
  static async initializeNew(fence:PersistentCloudMaintenanceFence,inventory:readonly string[]){
    const n=names(inventory),lease=await fence.acquireLease(),directory=join(fence.directory,'writers-v1');
    try{await noLinks(fence.directory);await mkdir(directory,{mode:0o700});const f=await open(join(directory,'state.json'),'wx',0o600);try{await f.writeFile(JSON.stringify({format:1,binding:fence.bindingSha256,inventory:hash(JSON.stringify(n)),slots:n.map(name=>({name,status:'EXPECTED',nonce:null,pid:null,closedEpoch:null,closedMaintenanceId:null}))}));await f.sync();}finally{await f.close();}}finally{await fence.releaseLease(lease);}
    return this.openExisting(fence,n);
  }
  static async openExisting(fence:PersistentCloudMaintenanceFence,inventory:readonly string[]){
    const registry=new CloudWriterRegistry(fence,names(inventory),join(fence.directory,'writers-v1'));await registry.#read();return registry;
  }
  async #read(ownLock=false){await noLinks(this.directory);if(!ownLock){try{await lstat(join(this.directory,'.writer-lock'));throw new Error('CLOUD_WRITER_REGISTRY_BUSY_OR_INTERRUPTED');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}const state=State.parse(await json(join(this.directory,'state.json')));
    if(state.binding!==this.fence.bindingSha256||state.inventory!==hash(JSON.stringify(this.inventory))||JSON.stringify(state.slots.map(s=>s.name))!==JSON.stringify(this.inventory))throw new Error('CLOUD_WRITER_REGISTRY_BINDING_CONFLICT');return state;}
  async #transaction<T>(work:(s:RegistryState)=>T|Promise<T>){
    await noLinks(this.directory);const lock=join(this.directory,'.writer-lock'),nonce=randomUUID(),deadline=Date.now()+1000;
    for(;;){try{await mkdir(lock,{mode:0o700});break;}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST'||Date.now()>=deadline)throw new Error('CLOUD_WRITER_LOCK_BUSY_OR_INTERRUPTED');await new Promise(done=>setTimeout(done,10));}}
    const owner=await open(join(lock,'owner.json'),'wx',0o600);try{await owner.writeFile(JSON.stringify({nonce,pid:process.pid}));await owner.sync();}finally{await owner.close();}
    // Unexpected validation/I/O errors retain the mutex. Logical denials return
    // a value and release it normally, without changing a participant's owner.
    const state=await this.#read(true),result=await work(state),pending=join(this.directory,'pending-'+randomUUID()+'.json'),f=await open(pending,'wx',0o600);
    try{await f.writeFile(JSON.stringify(State.parse(state)));await f.sync();}finally{await f.close();}await rename(pending,join(this.directory,'state.json'));
    if((await json(join(lock,'owner.json'))).nonce!==nonce)throw new Error('CLOUD_WRITER_LOCK_OWNER_CHANGED');await unlink(join(lock,'owner.json'));await rmdir(lock);return result;
  }
  async register(name:string,openWriter:()=>Promise<CloudWriterClosePort>){
    Name.parse(name);const admission=await this.fence.acquireLease(),nonce=randomUUID();let claimed=false;
    try{
      claimed=await this.#transaction(s=>{const slot=s.slots.find(x=>x.name===name);if(!slot||slot.status!=='EXPECTED')return false;Object.assign(slot,{status:'OPEN',nonce,pid:process.pid});return true;});
      if(!claimed)throw new Error('CLOUD_WRITER_UNDECLARED_OR_ALREADY_OWNED');
      const port=await openWriter();this.#owned.set(name,{nonce,port,active:0,closing:false,closed:false,failed:false});
    }catch(error){if(claimed)await this.#mark(name,nonce,'FAILED');throw error;}finally{await this.fence.releaseLease(admission);}
  }
  async #mark(name:string,nonce:string,status:'CLOSED'|'FAILED'){
    const ticket=status==='CLOSED'?await this.currentMaintenanceTicket():null;
    const changed=await this.#transaction(s=>{const slot=s.slots.find(x=>x.name===name);if(!slot||slot.pid!==process.pid||slot.nonce!==nonce||slot.status!=='OPEN')return false;slot.status=status;slot.closedEpoch=ticket?.epoch??null;slot.closedMaintenanceId=ticket?.maintenanceId??null;return true;});
    if(!changed)throw new Error('CLOUD_WRITER_CLOSE_OWNERSHIP_CONFLICT');
  }
  async run<T>(name:string,work:()=>Promise<T>){
    const writer=this.#owned.get(name);if(!writer||writer.closed||writer.failed||writer.closing&&!this.fence.hasAdmittedOperation)throw new Error('CLOUD_WRITER_NOT_ADMITTED');writer.active++;
    try{return await this.fence.runAdmitted(work);}
    finally{writer.active--;}
  }
  async assertAllRegistered(){const s=await this.#read();if(s.slots.some(x=>x.status!=='OPEN'))throw new Error('CLOUD_WRITER_INVENTORY_INCOMPLETE');}
  async currentMaintenanceTicket():Promise<CloudMaintenanceTicket>{
    const value=await json(join(this.fence.directory,'state.json'));
    const ticket={bindingSha256:z.string().regex(/^[a-f0-9]{64}$/).parse(value.bindingSha256),maintenanceId:z.string().uuid().parse(value.maintenanceId),epoch:z.number().int().positive().parse(value.epoch)};
    if(value.state!=='FENCED')throw new Error('CLOUD_WRITER_MAINTENANCE_REQUIRED');await this.fence.drainSnapshot(ticket);return ticket;
  }
  async pauseAndCloseLocal(timeoutMs=5000){
    z.number().int().positive().max(60000).parse(timeoutMs);
    const ticket=await this.currentMaintenanceTicket();
    for(const writer of this.#owned.values())writer.closing=true;
    const deadline=Date.now()+timeoutMs;
    // A Provider can still have a valid admitted parent and must be allowed to
    // persist its result/usage. Pause all roots, then drain globally BEFORE
    // closing any resource which that operation may still need.
    for(const [name,writer] of this.#owned){if(writer.closed)continue;if(writer.failed)throw new Error('CLOUD_WRITER_CLOSE_NOT_VERIFIED');
      try{await bounded(writer.port.pause(),Math.max(1,deadline-Date.now()));}catch{writer.failed=true;await this.#mark(name,writer.nonce,'FAILED');throw new Error('CLOUD_WRITER_PAUSE_NOT_VERIFIED');}}
    while((await this.fence.drainSnapshot(ticket)).activeLeases){if(Date.now()>=deadline)throw new Error('CLOUD_WRITER_DRAIN_TIMEOUT');await new Promise(done=>setTimeout(done,5));}
    for(const [name,writer] of this.#owned){
      if(writer.closed)continue;if(writer.failed)throw new Error('CLOUD_WRITER_CLOSE_NOT_VERIFIED');
      try{
        while(writer.active){if(Date.now()>=deadline)throw new Error('CLOUD_WRITER_DRAIN_TIMEOUT');await new Promise(done=>setTimeout(done,5));}
        await bounded(writer.port.close(),Math.max(1,deadline-Date.now()));await bounded(writer.port.assertClosed(),Math.max(1,deadline-Date.now()));
        await this.#mark(name,writer.nonce,'CLOSED');writer.closed=true;
      }catch{writer.failed=true;await this.#mark(name,writer.nonce,'FAILED');throw new Error('CLOUD_WRITER_CLOSE_NOT_VERIFIED');}
    }
  }
  async waitAllClosed(ticket:CloudMaintenanceTicket,timeoutMs=5000){
    const deadline=Date.now()+timeoutMs;
    for(;;){const drain=await this.fence.drainSnapshot(ticket);let state:RegistryState;try{state=await this.#read();}catch(e){if((e as Error).message!=='CLOUD_WRITER_REGISTRY_BUSY_OR_INTERRUPTED'||Date.now()>=deadline)throw e;await new Promise(done=>setTimeout(done,10));continue;}
      if(state.slots.some(s=>s.status==='EXPECTED'||s.status==='FAILED'))throw new Error('CLOUD_WRITER_MISSING_OR_FAILED');
      if(!drain.activeLeases&&state.slots.every(s=>s.status==='CLOSED')){
        if(state.slots.some(s=>s.closedEpoch!==ticket.epoch||s.closedMaintenanceId!==ticket.maintenanceId))throw new Error('CLOUD_WRITER_CLOSURE_EPOCH_CONFLICT');
        return Object.freeze({kind:'DECLARED_WRITER_CLOSURE_V1',binding:state.binding,inventory:state.inventory,ticket,names:[...this.inventory],stateSha256:hash(JSON.stringify(state)),allDeclaredWritersClosed:true,grantsProductionBackupOrMigration:false});
      }
      if(Date.now()>=deadline)throw new Error('CLOUD_ALL_WRITER_CLOSE_TIMEOUT');await new Promise(done=>setTimeout(done,10));
    }
  }
  async resumeVerifiedNormalCloudRestart(permit:CloudCleanRestartPermit){
    const proof=await inspectNormalCloudRestart(permit,this);await this.waitAllClosed(proof.ticket);
    const prepared=await this.#transaction(async state=>{
      if(hash(JSON.stringify(state))!==proof.registrySha256||(await this.fence.drainSnapshot(proof.ticket)).activeLeases||state.slots.some(s=>s.status!=='CLOSED'||s.closedEpoch!==proof.ticket.epoch||s.closedMaintenanceId!==proof.ticket.maintenanceId))return false;
      for(const slot of state.slots)Object.assign(slot,{status:'EXPECTED',nonce:null,pid:null,closedEpoch:null,closedMaintenanceId:null});return true;
    });if(!prepared)throw new Error('CLOUD_COLD_REGISTRY_CONFLICT');
    sealNormalCloudRegistryReset(permit,this,hash(await readFile(join(this.directory,'state.json'),'utf8')));
    await this.fence.resumeVerifiedNormalCloudRestart(permit);
  }
  async resumeVerifiedInitialCloudRecovery(permit:object){
    const proof=await inspectInitialCloudRecovery(permit,this);await this.waitAllClosed(proof.ticket);
    const prepared=await this.#transaction(async state=>{
      if(hash(JSON.stringify(state))!==proof.registrySha256||(await this.fence.drainSnapshot(proof.ticket)).activeLeases||state.slots.some(s=>s.status!=='CLOSED'||s.closedEpoch!==1||s.closedMaintenanceId!==proof.ticket.maintenanceId))return false;
      for(const slot of state.slots)Object.assign(slot,{status:'EXPECTED',nonce:null,pid:null,closedEpoch:null,closedMaintenanceId:null});return true;
    });if(!prepared)throw new Error('CLOUD_INITIAL_RECOVERY_REGISTRY_CONFLICT');
    sealInitialCloudRegistryReset(permit,this,hash(await readFile(join(this.directory,'state.json'),'utf8')));
    await this.fence.resumeVerifiedInitialCloudRecovery(permit);
  }
  /** Business-ready interrupted shutdown: slots of the dead previous container
   * (OPEN/FAILED/CLOSED of any epoch) return to EXPECTED for the new runtime. */
  async resumeVerifiedInterruptedBusiness(permit:CloudInterruptedResumePermit){
    const proof=await inspectInterruptedBusinessResume(permit,this);
    const prepared=await this.#transaction(async state=>{
      if(hash(JSON.stringify(state))!==proof.registrySha256)return false;
      for(const slot of state.slots)Object.assign(slot,{status:'EXPECTED',nonce:null,pid:null,closedEpoch:null,closedMaintenanceId:null});return true;
    });if(!prepared)throw new Error('CLOUD_INTERRUPTED_RESUME_REGISTRY_CONFLICT');
    sealInterruptedRegistryReset(permit,this,hash(await readFile(join(this.directory,'state.json'),'utf8')));
    await retireInterruptedColdArtifacts(permit,this);
    await this.fence.resumeVerifiedInterruptedBusiness(permit);
  }
  async resumeVerifiedSyntheticRestart(permit:SyntheticCloudRestartPermit){
    const proof=await inspectSyntheticRestartPermit(permit,this);await this.waitAllClosed(proof.ticket);
    const prepared=await this.#transaction(async state=>{
      if(hash(JSON.stringify(state))!==proof.registrySha256||(await this.fence.drainSnapshot(proof.ticket)).activeLeases||state.slots.some(s=>s.status!=='CLOSED'||s.closedEpoch!==proof.ticket.epoch||s.closedMaintenanceId!==proof.ticket.maintenanceId))return false;
      for(const slot of state.slots)Object.assign(slot,{status:'EXPECTED',nonce:null,pid:null,closedEpoch:null,closedMaintenanceId:null});return true;
    });if(!prepared)throw new Error('CLOUD_RESTART_REGISTRY_CONFLICT');
    sealPreparedSyntheticRestart(permit,this,hash(await readFile(join(this.directory,'state.json'),'utf8')));
    // Crash between preparation and resume remains FENCED; no stale-lock or
    // owner stealing recovery is attempted here. Explicit new runtime only.
    await this.fence.resumeVerifiedSyntheticRestart(permit);
  }
}
