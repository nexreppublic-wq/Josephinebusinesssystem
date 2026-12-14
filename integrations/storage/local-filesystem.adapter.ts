import {createReadStream} from 'node:fs';
import {mkdir,open,rename,stat,unlink,lstat,realpath} from 'node:fs/promises';
import {dirname,resolve,sep} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {StorageAdapter,StoredFileMetadata} from './storage-adapter.js';
import type {RuntimeOperationScope} from '../../core/agent-runtime/operation-scope.js';
export class LocalPrivateFilesystemAdapter implements StorageAdapter {
 readonly name='private-filesystem';
 constructor(private readonly root:string,private readonly operationScope?:Pick<RuntimeOperationScope,'run'>){}
 private path(key:string){
  if(!/^[a-zA-Z0-9/-]+\.[a-z0-9]+$/.test(key)||key.includes('..')||key.startsWith('/'))throw new Error('Invalid storage key.');
  const target=resolve(this.root,key);if(!target.startsWith(resolve(this.root)+sep))throw new Error('Invalid storage key.');return target;
 }
 private async safe(key:string,create=false){
  const target=this.path(key);if(create)await mkdir(dirname(target),{recursive:true});
  const base=await realpath(this.root),parent=await realpath(dirname(target));
  if(parent!==base&&!parent.startsWith(base+sep))throw new Error('Invalid storage location.');
  try{if((await lstat(target)).isSymbolicLink())throw new Error('Invalid storage location.');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  return target;
 }
 async put(key:string,body:AsyncIterable<Uint8Array>,limit:number,validate:(m:StoredFileMetadata)=>void){
  return this.operationScope?this.operationScope.run(()=>this.putAdmitted(key,body,limit,validate)):this.putAdmitted(key,body,limit,validate);
 }
 private async putAdmitted(key:string,body:AsyncIterable<Uint8Array>,limit:number,validate:(m:StoredFileMetadata)=>void){
  const target=await this.safe(key,true);if(await this.exists(key))throw new Error('Storage object already exists.');
  const temp=target+'.'+randomUUID()+'.pending';const handle=await open(temp,'wx',0o600);
  let size=0;const hash=createHash('sha256');const headers:Buffer[]=[];let headerSize=0;
  try{
   for await(const value of body){const chunk=Buffer.from(value);size+=chunk.length;if(size>limit)throw new Error('File exceeds the permitted size.');hash.update(chunk);
    if(headerSize<65536){const part=chunk.subarray(0,65536-headerSize);headers.push(part);headerSize+=part.length;}
    let offset=0;while(offset<chunk.length){const written=await handle.write(chunk,offset,chunk.length-offset);offset+=written.bytesWritten;}
   }
   const metadata={byteSize:size,checksumSha256:hash.digest('hex'),prefix:Buffer.concat(headers)};validate(metadata);await handle.sync();await handle.close();await rename(temp,target);return metadata;
  }catch(error){await handle.close().catch(()=>{});await unlink(temp).catch(()=>{});throw error;}
 }
 async *retrieve(key:string,range?:{start:number;end:number}){const path=await this.safe(key);yield*createReadStream(path,range??{});}
 async exists(key:string){try{const p=await this.safe(key);return(await stat(p)).isFile();}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
 async metadata(key:string){return{byteSize:(await stat(await this.safe(key))).size};}
 async archive(key:string){if(!await this.exists(key))throw new Error('Asset file unavailable.'); /* Logical archive lives in SQL; bytes are preserved. */}
}
