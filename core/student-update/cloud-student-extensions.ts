import {readFile,lstat,open,rename,unlink} from 'node:fs/promises';import {resolve,join,dirname,isAbsolute,relative,sep} from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {z} from 'zod';
import type {CloudWriterRegistry,CloudWriterClosePort} from './cloud-writer-registry.js';
import {CloudResourceScope} from './cloud-resource-scope.js';
import type {inspectCloudExtensionLayout} from './cloud-extension-layout.js';
const digest=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
const Id=z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const Manifest=z.object({format:z.literal(1),mappingSha256:z.string().regex(/^[a-f0-9]{64}$/),sourcePolicy:z.literal('PRESERVE_NO_OFFICIAL_EXECUTION'),participants:z.array(Id).max(16)}).strict();
async function safe(path:string){for(let p=resolve(path);;){const s=await lstat(p);if(s.isSymbolicLink()||s.isFile()&&s.nlink!==1)throw new Error('CLOUD_EXTENSION_LINK_OR_HARDLINK');const parent=dirname(p);if(parent===p)break;p=parent;}}
/** Unknown plugins are NOT started or assumed closed. Existing source stays
 * byte-for-byte data. Executable participants require explicit actual ports. */
export class CloudStudentExtensions {
  private constructor(readonly layout:Awaited<ReturnType<typeof inspectCloudExtensionLayout>>,readonly scope:CloudResourceScope){}
  static async register(layout:Awaited<ReturnType<typeof inspectCloudExtensionLayout>>,registry:CloudWriterRegistry,participants:Readonly<Record<string,()=>Promise<CloudWriterClosePort>>>){
    const path=join(layout.root,'private-config/student-extension-writers.json');await safe(path);const stat=await lstat(path);if(!stat.isFile()||stat.size>16384)throw new Error('CLOUD_EXTENSION_WRITER_MANIFEST_REQUIRED');
    const manifest=Manifest.parse(JSON.parse(await readFile(path,'utf8'))),ids=[...manifest.participants].sort();
    if(manifest.mappingSha256!==layout.mappingSha256||new Set(ids).size!==ids.length||JSON.stringify(ids)!==JSON.stringify(Object.keys(participants).sort()))throw new Error('CLOUD_EXTENSION_PARTICIPANT_INVENTORY_CONFLICT');
    const ports:CloudWriterClosePort[]=[];
    const scope=new CloudResourceScope(registry,'student-extensions',async()=>{for(const port of ports){await port.close();await port.assertClosed();}});
    await registry.register('student-extensions',async()=>{
      try{for(const id of ids)ports.push(await participants[id]!());}
      catch(error){for(const port of ports){await port.pause();await port.close();await port.assertClosed();}throw error;}
      return {pause:async()=>{await scope.pause();for(const port of ports)await port.pause();},close:()=>scope.close(),assertClosed:()=>scope.assertClosed()};
    });
    return new CloudStudentExtensions(layout,scope);
  }
  runParticipant<T>(work:()=>Promise<T>){return this.scope.run(work);}
  /** Explicit Student editing only. No updater calls this API. Atomic CAS,
   * no recursive delete, no source evaluation and no official Core writes. */
  saveStudentFile(input:{domain:'extensions'|'custom';relativePath:string;expectedSha256:string|null;bytes:Uint8Array}){
    return this.scope.run(async()=>{
      const rel=input.relativePath;
      if(!rel||isAbsolute(rel)||rel.includes('\\')||/[\x00-\x1f:*?"<>|]/.test(rel)||rel.split('/').some(s=>!s||s==='.'||s==='..'||/[.\s]$/.test(s)||/^(?:\.git|\.env|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))||!['extensions','custom'].includes(input.domain)||input.bytes.byteLength>1024*1024)throw new Error('CLOUD_EXTENSION_EDIT_SCOPE_INVALID');
      const root=this.layout[input.domain],path=resolve(root,rel),delta=relative(root,path);if(!delta||delta.startsWith('..'+sep)||isAbsolute(delta))throw new Error('CLOUD_EXTENSION_EDIT_SCOPE_INVALID');
      await safe(dirname(path));const lockPath=path+'.student-edit.lock',lock=await open(lockPath,'wx',0o600);
      try{let previous:string|null=null;try{await safe(path);if(!(await lstat(path)).isFile())throw new Error('CLOUD_EXTENSION_REGULAR_FILE_REQUIRED');previous=digest(await readFile(path));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      if(previous!==input.expectedSha256)throw new Error('CLOUD_EXTENSION_EDIT_CONFLICT');
      const temp=path+'.student-edit-'+randomUUID()+'.tmp',handle=await open(temp,'wx',0o600);
      try{await handle.writeFile(input.bytes);await handle.sync();}finally{await handle.close();}
      // Cooperating processes share the exclusive per-file lock. An unknown
      // editor/process still requires explicit inventory/UAT before upgrade.
      let current:string|null=null;try{await safe(path);current=digest(await readFile(path));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      if(current!==previous){await unlink(temp);throw new Error('CLOUD_EXTENSION_EDIT_CONFLICT');}
      await rename(temp,path);return {sha256:digest(input.bytes),bytes:input.bytes.byteLength};
      }finally{await lock.close();await unlink(lockPath);}
    });
  }
}
