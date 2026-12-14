import {takeInitialCloudFencePermit,takeInterruptedFencePermit,takeNormalCloudFencePermit,type CloudCleanRestartPermit,type CloudInterruptedResumePermit} from './cloud-clean-restart.js';
import {mkdir,open,readFile,rename,lstat,unlink,rmdir} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {z} from 'zod';
import type {CloudLicensePort} from './cloud-coordination.js';
import {takePreparedSyntheticRestart,type SyntheticCloudRestartPermit} from './cloud-synthetic-restart.js';
const Lease=z.object({id:z.string().uuid(),nonce:z.string().uuid(),pid:z.number().int().positive()}).strict();
const LockOwner=z.object({nonce:z.string().uuid(),pid:z.number().int().positive()}).strict();
const State=z.object({format:z.literal(1),bindingSha256:z.string().regex(/^[a-f0-9]{64}$/),epoch:z.number().int().nonnegative(),
  state:z.enum(['RUNNING','FENCED']),maintenanceId:z.string().uuid().nullable(),leases:z.array(Lease).max(1000)}).strict();
type StateType=z.infer<typeof State>;
export type PersistentCloudLease=z.infer<typeof Lease>;
export interface CloudMaintenanceTicket {bindingSha256:string;maintenanceId:string;epoch:number}
async function noLinks(path:string){let p=resolve(path);for(;;){if((await lstat(p)).isSymbolicLink())throw new Error('CLOUD_FENCE_LINK_FORBIDDEN');const next=dirname(p);if(next===p)break;p=next;}}
async function json(path:string){const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>256*1024)throw new Error('CLOUD_FENCE_FILE_INVALID');return JSON.parse(await readFile(path,'utf8')) as unknown;}
const transientObservationErrors=new Set(['EAGAIN','EBUSY','EINTR','EIO','EMFILE','ENFILE','ESTALE','ETIMEDOUT']);
function errno(error:unknown){return (error as NodeJS.ErrnoException)?.code;}
// Process-wide: several fence objects in one process share one lock directory,
// so a transaction of ANY of them is live for every observer in this process.
const activeTransactionNonces=new Set<string>();
/** How long a transaction waits for `.coordination-lock` before CLOUD_COORDINATION_BUSY_OR_INTERRUPTED. */
export const CLOUD_COORDINATION_LOCK_WAIT_MS=1000;
/** A lease release waits longer (see releaseLease); still below the 12 s shutdown drain. */
export const CLOUD_LEASE_RELEASE_LOCK_WAIT_MS=10_000;
function alive(pid:number){try{process.kill(pid,0);return true;}catch(error){return errno(error)==='EPERM';}}
/** Shared-filesystem admission barrier, NOT a database-close/backup receipt.
 * Every participating worker must acquire a lease for its entire operation.
 * No timeout/stale-lock removal, implicit initialization, activation or resume.
 * The only explicit resume path requires a verified synthetic restart permit.
 * Real Railway filesystem, all-writer registration and closure remain gated. */
export class PersistentCloudMaintenanceFence {
  readonly #operations=new AsyncLocalStorage<{live:boolean;admission:{lease:PersistentCloudLease;users:number}}>();
  private constructor(readonly directory:string,readonly bindingSha256:string,readonly license:CloudLicensePort){}
  static async initializeNew(directory:string,bindingSha256:string,license:CloudLicensePort){
    license.assertReady();State.shape.bindingSha256.parse(bindingSha256);directory=resolve(directory);await noLinks(dirname(directory));
    // New, empty control directory only. Existing volumes are never initialized.
    await mkdir(directory,{mode:0o700});const file=await open(join(directory,'state.json'),'wx',0o600);
    try{await file.writeFile(JSON.stringify(State.parse({format:1,bindingSha256,epoch:0,state:'RUNNING',maintenanceId:null,leases:[]})));await file.sync();}finally{await file.close();}
    return this.openExisting(directory,bindingSha256,license);
  }
  static async openExisting(directory:string,bindingSha256:string,license:CloudLicensePort){
    State.shape.bindingSha256.parse(bindingSha256);directory=resolve(directory);await noLinks(directory);
    const value=State.parse(await json(join(directory,'state.json')));if(value.bindingSha256!==bindingSha256)throw new Error('CLOUD_FENCE_BINDING_CONFLICT');
    return new PersistentCloudMaintenanceFence(directory,bindingSha256,license);
  }
  private async transaction<T>(work:(state:StateType,save:(state:StateType)=>Promise<void>)=>Promise<T>,lockWaitMs=CLOUD_COORDINATION_LOCK_WAIT_MS):Promise<T>{
    await noLinks(this.directory);const lock=join(this.directory,'.coordination-lock'),nonce=randomUUID();
    const deadline=Date.now()+lockWaitMs;
    // Registered before the lock exists, so an observer never sees our lock unowned.
    activeTransactionNonces.add(nonce);
    try{
    for(;;){try{await mkdir(lock,{mode:0o700});break;}catch(error){
      if((error as NodeJS.ErrnoException).code!=='EEXIST'||Date.now()>=deadline)throw new Error('CLOUD_COORDINATION_BUSY_OR_INTERRUPTED');
      await new Promise(done=>setTimeout(done,10));}}
    // A crash or unexpected I/O/validation failure deliberately retains this lock.
      const owner=await open(join(lock,'owner.json'),'wx',0o600);try{await owner.writeFile(JSON.stringify({nonce,pid:process.pid}));await owner.sync();}finally{await owner.close();}
      const state=State.parse(await json(join(this.directory,'state.json')));
      if(state.bindingSha256!==this.bindingSha256)throw new Error('CLOUD_FENCE_BINDING_CONFLICT');
      const result=await work(state,async next=>{
        const value=State.parse(next);if(value.bindingSha256!==this.bindingSha256)throw new Error('CLOUD_FENCE_BINDING_CONFLICT');
        const pending=join(this.directory,'pending-'+randomUUID()+'.json'),file=await open(pending,'wx',0o600);
        try{await file.writeFile(JSON.stringify(value));await file.sync();}finally{await file.close();}
        await rename(pending,join(this.directory,'state.json'));
      });
      const identity=await json(join(lock,'owner.json')) as {nonce?:unknown};if(identity.nonce!==nonce)throw new Error('CLOUD_FENCE_LOCK_CHANGED');
      await unlink(join(lock,'owner.json'));await rmdir(lock);return result;
    }finally{activeTransactionNonces.delete(nonce);}
  }
  async acquireLease():Promise<PersistentCloudLease>{
    this.license.assertReady();
    const lease=await this.transaction(async(state,save)=>{
      if(state.state!=='RUNNING'||state.leases.length>=1000)return null;
      // Denials do not strand the mutex; unexpected I/O failures do.
      try{this.license.assertReady();}catch{return null;}
      const value={id:randomUUID(),nonce:randomUUID(),pid:process.pid};state.leases.push(value);await save(state);return value;
    });if(!lease)throw new Error('CLOUD_UPGRADE_WRITES_FENCED');return lease;
  }
  get hasAdmittedOperation(){const frame=this.#operations.getStore();return !!frame?.live&&frame.admission.users>0;}
  /** Children own a reference, even if an HTTP response closes before them.
   * Detached callbacks from an ended frame cannot mint new admission. */
  async runAdmitted<T>(work:()=>Promise<T>):Promise<T>{
    const inherited=this.#operations.getStore(),parent=inherited?.live?inherited:undefined;
    this.license.assertReady();
    const admission=parent?.admission??{lease:await this.acquireLease(),users:0};
    admission.users++;const frame={live:true,admission};
    try{return await this.#operations.run(frame,work);}
    finally{frame.live=false;admission.users--;if(!admission.users)await this.releaseLease(admission.lease);}
  }
  async releaseLease(lease:PersistentCloudLease){
    // Releasing only removes this process's own lease; it grants nothing. It waits
    // longer for the lock than an admission does, because a release given up
    // leaves the lease in state.json and every later drain then times out.
    Lease.parse(lease);const released=await this.transaction(async(state,save)=>{
      const index=state.leases.findIndex(x=>x.id===lease.id&&x.nonce===lease.nonce&&x.pid===lease.pid);
      if(index<0)return false;state.leases.splice(index,1);await save(state);return true;
    },CLOUD_LEASE_RELEASE_LOCK_WAIT_MS);if(!released)throw new Error('CLOUD_LEASE_RELEASE_CONFLICT');
  }
  async beginMaintenance(maintenanceId=randomUUID()):Promise<CloudMaintenanceTicket>{
    z.string().uuid().parse(maintenanceId);
    // Blocking admission grants no business/backup privilege, and must also
    // work for a safe shutdown after License expiry.
    const ticket=await this.transaction(async(state,save)=>{
      if(state.state==='FENCED'&&state.maintenanceId!==maintenanceId)return null;
      if(state.state==='RUNNING'){state.state='FENCED';state.epoch++;state.maintenanceId=maintenanceId;await save(state);}
      return {bindingSha256:state.bindingSha256,maintenanceId,epoch:state.epoch};
    });if(!ticket)throw new Error('CLOUD_MAINTENANCE_CONFLICT');return ticket;
  }
  async drainSnapshot(ticket:CloudMaintenanceTicket){
    if(ticket.bindingSha256!==this.bindingSha256)throw new Error('CLOUD_FENCE_BINDING_CONFLICT');
    const result=await this.transaction(async state=>state.state==='FENCED'&&state.maintenanceId===ticket.maintenanceId&&state.epoch===ticket.epoch?
      {activeLeases:state.leases.length,writerClosureVerified:false as const,grantsBackupOrMigration:false as const}:null);
    if(!result)throw new Error('CLOUD_MAINTENANCE_CONFLICT');return result;
  }
  /** Read-only maintenance observation. It never creates a coordination lock or
   * durable lease. A provably active lock means "retry next poll"; malformed or
   * unowned residual lock state remains fail closed. */
  async maintenancePendingSnapshot(){
    try{await noLinks(this.directory);}catch(error){
      if(error instanceof Error&&error.message==='CLOUD_FENCE_LINK_FORBIDDEN')throw error;
      if(transientObservationErrors.has(errno(error)??''))return false;
      throw new Error('CLOUD_FENCE_STATE_INVALID');
    }
    const lock=join(this.directory,'.coordination-lock');let lockStatus;
    try{lockStatus=await lstat(lock);}catch(error){
      if(errno(error)==='ENOENT')lockStatus=undefined;
      else if(transientObservationErrors.has(errno(error)??''))return false;
      else throw new Error('CLOUD_FENCE_LOCK_INVALID');
    }
    if(lockStatus){
      if(!lockStatus.isDirectory()||lockStatus.isSymbolicLink())throw new Error('CLOUD_FENCE_LOCK_INVALID');
      let ownerValue:unknown;
      try{ownerValue=await json(join(lock,'owner.json'));}catch(error){
        if(errno(error)==='ENOENT'&&activeTransactionNonces.size)return false;
        if(transientObservationErrors.has(errno(error)??''))return false;
        throw new Error(errno(error)==='ENOENT'?'CLOUD_FENCE_LOCK_UNOWNED':'CLOUD_FENCE_LOCK_INVALID');
      }
      let owner:z.infer<typeof LockOwner>;try{owner=LockOwner.parse(ownerValue);}catch{throw new Error('CLOUD_FENCE_LOCK_INVALID');}
      if(owner.pid===process.pid){if(activeTransactionNonces.has(owner.nonce))return false;throw new Error('CLOUD_FENCE_LOCK_UNOWNED');}
      if(alive(owner.pid))return false;
      throw new Error('CLOUD_FENCE_LOCK_UNOWNED');
    }
    let state:StateType;
    try{state=State.parse(await json(join(this.directory,'state.json')));}catch(error){
      if(error instanceof Error&&['CLOUD_FENCE_LINK_FORBIDDEN','CLOUD_FENCE_FILE_INVALID'].includes(error.message))throw error;
      if(transientObservationErrors.has(errno(error)??''))return false;
      throw new Error('CLOUD_FENCE_STATE_INVALID');
    }
    if(state.bindingSha256!==this.bindingSha256)throw new Error('CLOUD_FENCE_BINDING_CONFLICT');
    return state.state==='FENCED';
  }
  async maintenancePending(){return this.maintenancePendingSnapshot();}
  async resumeVerifiedNormalCloudRestart(permit:CloudCleanRestartPermit){
    const ticket=await takeNormalCloudFencePermit(permit,this);
    const resumed=await this.transaction(async(state,save)=>{
      if(state.state!=='FENCED'||state.maintenanceId!==ticket.maintenanceId||state.epoch!==ticket.epoch||state.leases.length)return false;
      this.license.assertReady();state.state='RUNNING';state.maintenanceId=null;state.epoch++;await save(state);return true;
    });if(!resumed)throw new Error('CLOUD_COLD_RESTART_STATE_CONFLICT');
  }
  async resumeVerifiedInitialCloudRecovery(permit:object){
    const ticket=await takeInitialCloudFencePermit(permit,this);
    const resumed=await this.transaction(async(state,save)=>{
      if(state.state!=='FENCED'||state.maintenanceId!==ticket.maintenanceId||state.epoch!==1||ticket.epoch!==1||state.leases.length)return false;
      this.license.assertReady();state.state='RUNNING';state.maintenanceId=null;state.epoch++;await save(state);return true;
    });if(!resumed)throw new Error('CLOUD_INITIAL_RECOVERY_STATE_CONFLICT');
  }
  /** Business-ready interrupted shutdown only (see cloud-clean-restart.ts).
   * Leases belong to the dead previous container (single Railway replica). */
  async resumeVerifiedInterruptedBusiness(permit:CloudInterruptedResumePermit){
    const ticket=await takeInterruptedFencePermit(permit,this);
    const resumed=await this.transaction(async(state,save)=>{
      if(state.state!=='FENCED'||state.maintenanceId!==ticket.maintenanceId||state.epoch!==ticket.epoch)return false;
      this.license.assertReady();state.leases=[];state.state='RUNNING';state.maintenanceId=null;state.epoch++;await save(state);return true;
    });if(!resumed)throw new Error('CLOUD_INTERRUPTED_RESUME_STATE_CONFLICT');
  }
  async resumeVerifiedSyntheticRestart(permit:SyntheticCloudRestartPermit){
    const ticket=await takePreparedSyntheticRestart(permit,this);
    const resumed=await this.transaction(async(state,save)=>{
      if(state.state!=='FENCED'||state.maintenanceId!==ticket.maintenanceId||state.epoch!==ticket.epoch||state.leases.length)return false;
      this.license.assertReady();state.state='RUNNING';state.maintenanceId=null;state.epoch++;await save(state);return true;
    });if(!resumed)throw new Error('CLOUD_RESTART_STATE_CONFLICT');
  }
}
