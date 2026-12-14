import type {RuntimeOperationScope} from '../agent-runtime/operation-scope.js';
import type {CloudWriterClosePort,CloudWriterRegistry} from './cloud-writer-registry.js';
/** Lifecycle for a concrete resource whose operations all use run. The close
 * callback is the actual resource release, never a declaration of readiness. */
export class CloudResourceScope implements RuntimeOperationScope,CloudWriterClosePort {
  #accepting=true;#closed=false;#active=0;
  constructor(readonly registry:CloudWriterRegistry,readonly name:string,readonly release:()=>Promise<void>,readonly validate?:()=>Promise<void>){}
  get closed(){return this.#closed;}
  async run<T>(work:()=>Promise<T>){
    if(this.#closed||!this.#accepting&&!this.registry.fence.hasAdmittedOperation)throw new Error('CLOUD_RESOURCE_CLOSED');
    this.#active++;try{return await this.registry.run(this.name,async()=>{await this.validate?.();return work();});}finally{this.#active--;}
  }
  async pause(){this.#accepting=false;}
  async close(){if(this.#active)throw new Error('CLOUD_RESOURCE_NOT_DRAINED');await this.release();this.#closed=true;}
  async assertClosed(){if(this.#accepting||!this.#closed||this.#active)throw new Error('CLOUD_RESOURCE_CLOSE_NOT_VERIFIED');}
}
