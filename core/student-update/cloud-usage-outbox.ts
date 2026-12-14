import {lstat} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {installProviderUsageOutboxScope,type ProviderUsageOutboxScope} from '../usage/provider-usage.service.js';
import type {CloudWriterRegistry,CloudWriterClosePort} from './cloud-writer-registry.js';

/** Actual existing writeProviderUsageOutbox + synchronizeOutbox use this scope.
 * No persistent file handles exist: successful close proves all admitted
 * write/rename/read/ingest promises settled and further operations are denied. */
export class CloudUsageOutbox implements ProviderUsageOutboxScope,CloudWriterClosePort {
  #accepting=true;#closed=false;#active=0;
  private constructor(readonly directory:string,readonly registry:CloudWriterRegistry){}
  get closed(){return this.#closed;}
  static async register(directory:string,registry:CloudWriterRegistry){
    const writer=new CloudUsageOutbox(resolve(directory),registry);
    await writer.#validate();
    await registry.register('usage-outbox',async()=>{installProviderUsageOutboxScope(writer);return writer;});
    return writer;
  }
  async #validate(){for(let p=this.directory;;){const s=await lstat(p);if(s.isSymbolicLink()||!s.isDirectory())throw new Error('CLOUD_USAGE_OUTBOX_UNSAFE_PATH');const parent=dirname(p);if(parent===p)break;p=parent;}}
  async run<T>(work:()=>Promise<T>){
    if(this.#closed||!this.#accepting&&!this.registry.fence.hasAdmittedOperation)throw new Error('CLOUD_USAGE_OUTBOX_CLOSED');
    this.#active++;
    try{return await this.registry.run('usage-outbox',async()=>{await this.#validate();return work();});}
    finally{this.#active--;}
  }
  async pause(){this.#accepting=false;}
  async close(){if(this.#active)throw new Error('CLOUD_USAGE_OUTBOX_NOT_DRAINED');this.#closed=true;}
  async assertClosed(){if(!this.#closed||this.#accepting||this.#active)throw new Error('CLOUD_USAGE_OUTBOX_CLOSE_NOT_VERIFIED');}
}
