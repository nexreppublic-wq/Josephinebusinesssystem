import type {ApplicationDatabase,SqlExecutor} from '../../database/database.js';
import {resolve} from 'node:path';
import {CloudUpgradeCoordinator,CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS,type CloudLicensePort} from '../../core/student-update/cloud-coordination.js';
import {CloudWriterRegistry,type CloudWriterClosePort} from '../../core/student-update/cloud-writer-registry.js';
import {inspectCloudExtensionLayout,cloudVolumeBindingSha256,type CloudVolumeBinding} from '../../core/student-update/cloud-extension-layout.js';
import {verifyCloudStartupSchema,type CloudReleaseMigration} from '../../core/student-update/cloud-startup-schema.js';
import {StudentCloudConfigurationContract} from '../../core/deployment-config/student-cloud-contract.js';
import {CloudUsageOutbox} from '../../core/student-update/cloud-usage-outbox.js';
import {registerCloudProviderVault} from '../../core/student-update/cloud-provider-vault.js';
import type {OpenAIProviderConnectionOptions} from '../../core/provider-connection/openai-provider-connection.service.js';
import {CloudStudentExtensions} from '../../core/student-update/cloud-student-extensions.js';
import {CloudResourceScope} from '../../core/student-update/cloud-resource-scope.js';
import {installProviderOperationScope} from '../../core/agent-runtime/operation-scope.js';
import {startProductionDashboard,type CloudBusinessRuntime} from './student-cloud-runtime.js';
import {assertCloudReadOnlyQuery} from '../../core/student-update/cloud-read-only-query.js';
export const F_CLOUD_WRITERS=['business-database','business-workers','provider-vault','student-extensions','usage-outbox'] as const;

/** New joint-preparation entry, not an enabled deployment root. F keeps mount,
 * distribution, HTTPS/CSRF/Owner auth, identity and per-dispatch License guards.
 * No environment reads, activation, fresh initialization or migration here. */
export class FCloudJointSession {
  #database:ApplicationDatabase|undefined;
  #verification:Awaited<ReturnType<typeof verifyCloudStartupSchema>>|undefined;
  #starters:(()=>void)[]=[];#started=false;
  #workerScope:CloudResourceScope|undefined;#vaultReady=false;#extensionsReady=false;#outboxReady=false;
  constructor(readonly license:CloudLicensePort,readonly coordinator:CloudUpgradeCoordinator,readonly writers:CloudWriterRegistry,
    readonly volumeRoot:string,readonly binding:CloudVolumeBinding,readonly migrations:readonly CloudReleaseMigration[]){
    if(coordinator.license!==license||coordinator.persistent!==writers.fence||writers.fence.license!==license||JSON.stringify(writers.inventory)!==JSON.stringify([...F_CLOUD_WRITERS].sort()))throw new Error('CLOUD_JOINT_EXPLICIT_BINDING_REQUIRED');
    if(writers.fence.bindingSha256!==cloudVolumeBindingSha256(binding)||resolve(writers.fence.directory)!==resolve(volumeRoot,'upgrade-control'))throw new Error('CLOUD_JOINT_VOLUME_BINDING_CONFLICT');
  }
  async validateStorage(){this.license.assertReady();return inspectCloudExtensionLayout(this.volumeRoot,this.binding);}
  async openDatabase(open:()=>Promise<ApplicationDatabase>){
    if(this.#database)throw new Error('CLOUD_JOINT_DATABASE_ALREADY_OPEN');
    let wrapped:ApplicationDatabase|undefined;
    await this.writers.register('business-database',async()=>{
      const raw=await open();let closed=false,closing:Promise<void>|undefined;
      const close=()=>closing??=raw.close().then(()=>{closed=true;});
      try{this.#verification=await verifyCloudStartupSchema(raw,this.migrations);}catch(error){await close();throw error;}
      const run=<T>(work:()=>Promise<T>)=>this.coordinator.run(()=>this.writers.run('business-database',async()=>{if(closed||closing)throw new Error('CLOUD_DATABASE_CLOSED');return work();}));
      wrapped={query:(sql,p)=>this.coordinator.hasReadOnlyOperation?(assertCloudReadOnlyQuery(this.coordinator.readOnlyQueryId!,sql),raw.query(sql,p)):run(()=>raw.query(sql,p)),exec:sql=>this.coordinator.hasReadOnlyOperation?Promise.reject(new Error('CLOUD_READ_ONLY_QUERY_REQUIRED')):run(()=>raw.exec(sql)),transaction:work=>this.coordinator.hasReadOnlyOperation?Promise.reject(new Error('CLOUD_READ_ONLY_QUERY_REQUIRED')):run(()=>raw.transaction(async tx=>{
        let live=true;const guard:SqlExecutor={query:async(sql,p)=>{if(!live)throw new Error('CLOUD_TRANSACTION_SCOPE_ENDED');return tx.query(sql,p);},exec:async sql=>{if(!live)throw new Error('CLOUD_TRANSACTION_SCOPE_ENDED');await tx.exec(sql);}};
        try{return await work(guard);}finally{live=false;}
      })),close};
      return {pause:async()=>{},close,assertClosed:async()=>{if(!closed)throw new Error('CLOUD_DATABASE_CLOSE_NOT_VERIFIED');}};
    });
    this.#database=wrapped!;return wrapped!;
  }
  configuration(db:ApplicationDatabase){if(db!==this.#database)throw new Error('CLOUD_JOINT_DATABASE_MISMATCH');return new StudentCloudConfigurationContract(db,this.coordinator);}
  schemaVerification(db:ApplicationDatabase){if(db!==this.#database||!this.#verification)throw new Error('CLOUD_JOINT_DATABASE_MISMATCH');return this.#verification;}
  registerWriter(name:typeof F_CLOUD_WRITERS[number],open:()=>Promise<CloudWriterClosePort>){return this.writers.register(name,open);}
  async openUsageOutbox(){await this.validateStorage();const value=await CloudUsageOutbox.register(resolve(this.volumeRoot,'usage'),this.writers);this.#outboxReady=true;return value;}
  async openProviderVault(db:ApplicationDatabase,options:OpenAIProviderConnectionOptions){
    if(db!==this.#database)throw new Error('CLOUD_JOINT_DATABASE_MISMATCH');await this.validateStorage();
    const value=await registerCloudProviderVault({database:db,registry:this.writers,directory:resolve(this.volumeRoot,'private-config'),options});this.#vaultReady=true;return value.service;
  }
  async openStudentExtensions(participants:Readonly<Record<string,()=>Promise<CloudWriterClosePort>>>){const value=await CloudStudentExtensions.register(await this.validateStorage(),this.writers,participants);this.#extensionsReady=true;return value;}
  async registerWorkers(open:()=>Promise<CloudWriterClosePort>){
    await this.writers.register('business-workers',async()=>{const port=await open(),scope=new CloudResourceScope(this.writers,'business-workers',async()=>{await port.close();await port.assertClosed();});
      try{installProviderOperationScope(scope);this.#workerScope=scope;}catch(error){await port.pause();await port.close();await port.assertClosed();throw error;}
      return {pause:async()=>{await scope.pause();await port.pause();},close:()=>scope.close(),assertClosed:()=>scope.assertClosed()};});
  }
  get workerScope(){if(!this.#workerScope)throw new Error('CLOUD_WORKER_SCOPE_NOT_REGISTERED');return this.#workerScope;}
  deferStart(start:()=>void){if(this.#started)throw new Error('CLOUD_WRITERS_ALREADY_STARTED');this.#starters.push(start);}
  async startWriters(){await this.assertPrepared();await this.coordinator.run(async()=>{if(this.#started)throw new Error('CLOUD_WRITERS_ALREADY_STARTED');this.#started=true;for(const start of this.#starters)start();});}
  async assertPrepared(){this.license.assertReady();if(!this.#database)throw new Error('CLOUD_JOINT_DATABASE_NOT_PREPARED');if(!this.#workerScope||!this.#vaultReady||!this.#extensionsReady||!this.#outboxReady)throw new Error('CLOUD_CONCRETE_RESOURCES_NOT_PREPARED');await this.writers.assertAllRegistered();}
}
export async function startFCloudJointBusiness<Auth>(input:{auth:Auth;session:FCloudJointSession;
  openBusiness:(options:{auth:Auth;listen:false;session:FCloudJointSession})=>Promise<CloudBusinessRuntime>}){
  const s=input.session;await s.coordinator.run(()=>s.validateStorage());
  let raw:CloudBusinessRuntime|undefined;
  try{
    raw=await s.coordinator.run(()=>input.openBusiness({auth:input.auth,listen:false,session:s}));await s.startWriters();
    const runtime=await startProductionDashboard({auth:input.auth,listen:false,license:s.license,coordinator:s.coordinator,openBusiness:async()=>raw!});
    let shutdown:Promise<void>|undefined;
    return {...runtime,stop:()=>shutdown??=s.coordinator.quiesce(()=>raw!.pauseWorkers(),async()=>{
      await s.writers.pauseAndCloseLocal();await raw!.stop();const ticket=await s.writers.currentMaintenanceTicket();return void await s.writers.waitAllClosed(ticket);
    },CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS).then(()=>undefined),observeMaintenance:async()=>{
      if(!await s.writers.fence.maintenancePendingSnapshot())return false;
      shutdown??=(async()=>{await raw!.pauseWorkers();await s.writers.pauseAndCloseLocal();await raw!.stop();})();await shutdown;return true;
    }};
  }catch(error){
    // An incomplete factory is never admitted. Fence before shutting down any
    // resources; preserve failure/unknown owners for explicit recovery.
    await s.coordinator.quiesce(async()=>{await raw?.pauseWorkers();},async()=>{await raw?.stop();await s.writers.pauseAndCloseLocal();}).catch(()=>undefined);
    throw error;
  }
}
