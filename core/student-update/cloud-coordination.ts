import type {PersistentCloudMaintenanceFence,CloudMaintenanceTicket} from './persistent-cloud-fence.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import type {CloudReadOnlyQueryId} from './cloud-read-only-query.js';
export interface CloudLicensePort { assertReady():void }
/** Normal shutdown drain: in-flight requests (an AI reply, a lease release that
 * waits up to 10 s for the lock) may finish. Leaves room in start.mjs's 25 s
 * deadline (Railway drainingSeconds 30) for closing writers and the receipt. */
export const CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS=12_000;
/** Mandatory dependency supplied by F's existing CloudLicenseController. No
 * fallback, identity generation, activation, migration, or environment lookup. */
export class CloudUpgradeCoordinator {
  #state:'RUNNING'|'QUIESCING'|'QUIESCED'='RUNNING';
  #active=0;#receipt:object|null=null;
  readonly #readOnly=new AsyncLocalStorage<{live:boolean;queryId:CloudReadOnlyQueryId}>();
  constructor(readonly license:CloudLicensePort,readonly persistent?:PersistentCloudMaintenanceFence){if(persistent&&persistent.license!==license)throw new Error('CLOUD_EXPLICIT_GATE_REQUIRED');}
  get state(){return this.#state;}
  async run<T>(work:()=>Promise<T>){
    this.license.assertReady();if(this.#state!=='RUNNING'&&!this.persistent?.hasAdmittedOperation)throw new Error('CLOUD_UPGRADE_WRITES_FENCED');
    this.#active++;
    try{return await (this.persistent?this.persistent.runAdmitted(work):work());}
    finally{this.#active--;}
  }
  get hasReadOnlyOperation(){return this.#readOnly.getStore()?.live===true;}
  get readOnlyQueryId(){const frame=this.#readOnly.getStore();return frame?.live===true?frame.queryId:undefined;}
  async runReadOnly<T>(queryId:CloudReadOnlyQueryId,work:()=>Promise<T>){
    this.license.assertReady();if(this.#state!=='RUNNING')throw new Error('CLOUD_UPGRADE_WRITES_FENCED');
    this.#active++;const frame={live:true,queryId};
    try{return await this.#readOnly.run(frame,work);}
    finally{frame.live=false;this.#active--;}
  }
  async quiesce(stopWorkers:()=>Promise<void>,flushAndClose:()=>Promise<void>,timeoutMs=5000){
    // Shutdown/drain must still work after License expiry; privileged backup or
    // migration separately calls assertQuiesced, which DOES require readiness.
    if(this.#state!=='RUNNING')throw new Error('CLOUD_UPGRADE_ALREADY_FENCED');
    this.#state='QUIESCING';const ticket:CloudMaintenanceTicket|undefined=await this.persistent?.beginMaintenance();await stopWorkers();const deadline=Date.now()+timeoutMs;
    while(this.#active||(ticket&&(await this.persistent!.drainSnapshot(ticket)).activeLeases)){
      if(Date.now()>=deadline)throw new Error('CLOUD_DRAIN_TIMEOUT_REQUIRES_RECOVERY');await new Promise(done=>setTimeout(done,5));}
    await flushAndClose();this.#state='QUIESCED';this.#receipt=Object.freeze({closed:true});return this.#receipt;
  }
  assertRestorable(){this.license.assertReady();if(this.#state!=='QUIESCED')throw new Error('CLOUD_VERIFIED_QUIESCENCE_REQUIRED');
    if(this.persistent)throw new Error('CLOUD_ALL_WRITER_CLOSURE_NOT_VERIFIED');}
  assertQuiesced(receipt:object){this.license.assertReady();if(receipt!==this.#receipt)throw new Error('CLOUD_VERIFIED_QUIESCENCE_REQUIRED');this.assertRestorable();}
  // Restart is an explicit new runtime after restored/updated storage validation.
  // An interrupted/failed operation never silently reopens the writer fence.
}
export function guardCloudOperation<Args extends unknown[],Result>(gate:CloudUpgradeCoordinator,operation:(...args:Args)=>Promise<Result>){
  return (...args:Args)=>gate.run(()=>operation(...args));
}
