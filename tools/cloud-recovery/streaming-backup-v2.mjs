// Candidate codec for the existing lifecycle. No default installation, CLI,
// signature bypass, database API, activation, process control or network.
import {open,lstat,readdir,mkdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve,join,dirname,relative,isAbsolute,sep} from 'node:path';
import {createHash,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';

export const V2_MAGIC=Buffer.from('NEXREP-STUDENT-UPDATE-2\n');
export const DEFAULT_STREAM_LIMITS=Object.freeze({chunkBytes:65536,maxBytes:8*1024**3,maxFileBytes:8*1024**3,maxFiles:50000,maxDirectories:50000,maxMetadataBytes:8*1024**2});
const fail=c=>{throw Error(c);},sha=b=>createHash('sha256').update(b).digest('hex'),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const exact=(o,names)=>o&&typeof o==='object'&&!Array.isArray(o)&&same(Object.keys(o).sort(),[...names].sort());
function limits(value={}){const v={...DEFAULT_STREAM_LIMITS,...value};if(!exact(v,Object.keys(DEFAULT_STREAM_LIMITS)))fail('STREAM_LIMIT_INVALID');for(const k of Object.keys(v))if(!Number.isSafeInteger(v[k])||v[k]<1||v[k]>DEFAULT_STREAM_LIMITS[k])fail('STREAM_LIMIT_INVALID');return v;}
const stats=()=>({maxReadChunkBytes:0,metadataBytes:0,peakArrayBufferBytes:0,totalPayloadBytes:0});
function sample(s,n=0){s.maxReadChunkBytes=Math.max(s.maxReadChunkBytes,n);s.peakArrayBufferBytes=Math.max(s.peakArrayBufferBytes,process.memoryUsage().arrayBuffers);}
function relativeSafe(p){
 if(typeof p!=='string'||!p||Buffer.byteLength(p)>2048||p.includes('\\')||p.includes(':')||p.normalize('NFC')!==p||/[\x00-\x1f*?"<>|]/.test(p))fail('STREAM_RELATIVE_PATH_INVALID');
 for(const part of p.split('/'))if(!part||part==='.'||part==='..'||/[.\s]$/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)||part.toLowerCase()==='.git')fail('STREAM_RELATIVE_PATH_INVALID');
}
export async function noStreamLinks(p){
 if(!isAbsolute(p))fail('STREAM_ABSOLUTE_PATH_REQUIRED');
 for(let q=resolve(p);;q=dirname(q)){
  let s;try{s=await lstat(q);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(s&&(s.isSymbolicLink()||s.isFile()&&s.nlink!==1))fail('STREAM_LINK_OR_HARDLINK_REJECTED');
  if(q===dirname(q))break;
 }
}
async function info(p){await noStreamLinks(p);try{return await lstat(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function disjoint(...paths){for(const p of paths)if(!isAbsolute(p))fail('STREAM_ABSOLUTE_PATH_REQUIRED');for(let i=0;i<paths.length;i++)for(let j=0;j<i;j++){const a=resolve(paths[i]),b=resolve(paths[j]);for(const r of [relative(a,b),relative(b,a)])if(!r||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep)))fail('STREAM_SCOPE_OVERLAP');}}
const stamp=s=>({dev:s.dev,ino:s.ino,size:s.size,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs,nlink:s.nlink});
async function stableReader(file){const before=await info(file);if(!before?.isFile()||before.nlink!==1)fail('STREAM_REGULAR_FILE_REQUIRED');const fh=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));const opened=await fh.stat();if(!same(stamp(before),stamp(opened))){await fh.close();fail('STREAM_FILE_CHANGED');}return{fh,before};}
async function finishReader(file,fh,before){await noStreamLinks(file);const after=await fh.stat(),name=await lstat(file);if(!same(stamp(before),stamp(after))||!same(stamp(after),stamp(name)))fail('STREAM_FILE_CHANGED');}
async function writeAll(fh,buffer){let offset=0;while(offset<buffer.length){const{bytesWritten}=await fh.write(buffer,offset,buffer.length-offset);if(bytesWritten<1)fail('STREAM_SHORT_WRITE');offset+=bytesWritten;}}
async function exactRead(fh,n,position){const b=Buffer.allocUnsafe(n);let offset=0;while(offset<n){const{bytesRead}=await fh.read(b,offset,n-offset,position+offset);if(bytesRead<1)fail('STREAM_TRUNCATED_ARCHIVE');offset+=bytesRead;}return b;}
async function consumeFile(file,l,s,consume){
 const{fh,before}=await stableReader(file);if(before.size>l.maxFileBytes){await fh.close();fail('STREAM_FILE_LIMIT');}
 const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(l.chunkBytes);let position=0;
 try{while(position<before.size){const{bytesRead}=await fh.read(buffer,0,Math.min(buffer.length,before.size-position),position);if(bytesRead<1)fail('STREAM_SOURCE_TRUNCATED');const part=buffer.subarray(0,bytesRead);hash.update(part);if(consume)await consume(part);position+=bytesRead;sample(s,bytesRead);}await finishReader(file,fh,before);return{bytes:position,sha256:hash.digest('hex')};}
 finally{buffer.fill(0);await fh.close();}
}
export async function inventoryStreaming(root,{limits:limitOverrides}={}){
 const l=limits(limitOverrides),s=stats(),tree={files:[],directories:[]};let total=0;const names=new Set();
 if(!(await info(root))?.isDirectory())fail('STREAM_TREE_DIRECTORY_REQUIRED');
 async function visit(dir,prefix=''){
  for(const name of(await readdir(dir)).sort()){
   const rel=prefix?prefix+'/'+name:name;relativeSafe(rel);const folded=rel.toLowerCase();if(names.has(folded))fail('STREAM_PATH_COLLISION');names.add(folded);
   const file=join(root,rel),st=await info(file);
   if(st?.isDirectory()){if(tree.directories.length>=l.maxDirectories)fail('STREAM_TREE_LIMIT');tree.directories.push(rel);await visit(file,rel);}
   else if(st?.isFile()){if(tree.files.length>=l.maxFiles||total+st.size>l.maxBytes)fail('STREAM_TREE_LIMIT');const f=await consumeFile(file,l,s);total+=f.bytes;tree.files.push({path:rel,sha256:f.sha256,bytes:f.bytes});}
   else fail('STREAM_SPECIAL_FILE_REJECTED');
  }
 }await visit(root);return tree;
}
function validateTree(t,l){
 if(!exact(t,['files','directories'])||!Array.isArray(t.files)||!Array.isArray(t.directories)||t.files.length>l.maxFiles||t.directories.length>l.maxDirectories)fail('STREAM_METADATA_SCHEMA');
 let total=0;const paths=new Set(),dirs=new Set(t.directories);
 for(const p of t.directories){relativeSafe(p);const lower=p.toLowerCase();if(paths.has(lower))fail('STREAM_PATH_COLLISION');paths.add(lower);}
 for(const f of t.files){if(!exact(f,['path','sha256','bytes'])||!digest(f.sha256)||!Number.isSafeInteger(f.bytes)||f.bytes<0||f.bytes>l.maxFileBytes)fail('STREAM_METADATA_SCHEMA');relativeSafe(f.path);if(paths.has(f.path.toLowerCase()))fail('STREAM_PATH_COLLISION');paths.add(f.path.toLowerCase());total+=f.bytes;if(total>l.maxBytes)fail('STREAM_TREE_LIMIT');}
 for(const p of [...t.directories,...t.files.map(f=>f.path)]){const parts=p.split('/');parts.pop();while(parts.length){if(!dirs.has(parts.join('/')))fail('STREAM_PARENT_DIRECTORY_MISSING');parts.pop();}}
 return total;
}
function context(i){
 if(!Buffer.isBuffer(i.key)||i.key.length!==32||!digest(i.binding))fail('STREAM_KEY_AND_BINDING_REQUIRED');
 if(!i.receipt||i.receipt.bindingSha256!==i.binding||typeof i.maintenance?.assertStillClosed!=='function'||typeof i.maintenance?.assertPrivateDestination!=='function')fail('STREAM_MAINTENANCE_PORT_REQUIRED');
 return{l:limits(i.limits),s:stats(),key:Buffer.from(i.key)};
}
async function assertClosed(i){if(i.receipt.bindingSha256!==i.binding)fail('STREAM_MAINTENANCE_BINDING_CHANGED');await i.maintenance.assertStillClosed(i.receipt);}
async function safeNewFile(file){await noStreamLinks(file);if(await info(file))fail('STREAM_DESTINATION_EXISTS');if(!(await info(dirname(file)))?.isDirectory())fail('STREAM_DESTINATION_PARENT_REQUIRED');return open(file,'wx',0o600);}
async function newJson(file,value){const fh=await safeNewFile(file);try{await writeAll(fh,Buffer.from(JSON.stringify(value)+'\n'));await fh.sync();}finally{await fh.close();}}

export async function archiveStreamingV2(i){
 const{l,s,key}=context(i);let out;
 try{
  disjoint(i.source,i.profile,i.folder);await assertClosed(i);await noStreamLinks(i.folder);await i.maintenance.assertPrivateDestination(i.folder);
  const installation=await inventoryStreaming(i.source,{limits:l}),identity=await inventoryStreaming(i.profile,{limits:l});
  const total=validateTree(installation,l)+validateTree(identity,l);if(total>l.maxBytes)fail('STREAM_TREE_LIMIT');
  const metadata=Buffer.from(JSON.stringify({schema:2,binding:i.binding,installation,identity}));if(metadata.length>l.maxMetadataBytes)fail('STREAM_METADATA_LIMIT');s.metadataBytes=metadata.length;s.totalPayloadBytes=total;
  await assertClosed(i);const file=join(i.folder,'backup.student-update-v2');out=await safeNewFile(file);
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(V2_MAGIC);const archiveHash=createHash('sha256');
  const output=async b=>{archiveHash.update(b);await writeAll(out,b);};
  await output(V2_MAGIC);await output(nonce);const prefix=Buffer.alloc(4);prefix.writeUInt32BE(metadata.length);await output(cipher.update(prefix));await output(cipher.update(metadata));metadata.fill(0);
  for(const[root,t]of[[i.source,installation],[i.profile,identity]])for(const f of t.files){await assertClosed(i);const actual=await consumeFile(join(root,f.path),l,s,b=>output(cipher.update(b)));if(actual.sha256!==f.sha256||actual.bytes!==f.bytes)fail('STREAM_SOURCE_CHANGED_DURING_BACKUP');}
  await assertClosed(i);if(!same(await inventoryStreaming(i.source,{limits:l}),installation)||!same(await inventoryStreaming(i.profile,{limits:l}),identity))fail('STREAM_SOURCE_CHANGED_DURING_BACKUP');
  await assertClosed(i);await output(cipher.final());await output(cipher.getAuthTag());await out.sync();await out.close();out=null;
  sample(s);return{format:2,file,sha256:archiveHash.digest('hex'),installation,identity,metrics:s};
 }finally{key.fill(0);if(out)await out.close();}
}

async function archiveHandle(file,expected,l){
 if(!digest(expected))fail('STREAM_EXPECTED_ARCHIVE_SHA_REQUIRED');const{fh,before}=await stableReader(file);
 try{if(before.size<V2_MAGIC.length+12+16+4||before.size>l.maxBytes+l.maxMetadataBytes+V2_MAGIC.length+36)fail('STREAM_ARCHIVE_SIZE');const magic=await exactRead(fh,V2_MAGIC.length,0);if(!magic.equals(V2_MAGIC))fail('STREAM_FORMAT_NOT_V2_USE_AUTHENTICATED_LEGACY_DISPATCH');const nonce=await exactRead(fh,12,V2_MAGIC.length),tag=await exactRead(fh,16,before.size-16);return{fh,before,nonce,tag,expected,file};}catch(e){await fh.close();throw e;}
}
async function* decryptChunks(a,key,l,s){
 const decipher=createDecipheriv('aes-256-gcm',key,a.nonce);decipher.setAAD(V2_MAGIC);decipher.setAuthTag(a.tag);const hash=createHash('sha256').update(V2_MAGIC).update(a.nonce);let position=V2_MAGIC.length+12;const end=a.before.size-16;
 while(position<end){const encrypted=await exactRead(a.fh,Math.min(l.chunkBytes,end-position),position);hash.update(encrypted);position+=encrypted.length;sample(s,encrypted.length);const plain=decipher.update(encrypted);if(plain.length){try{yield plain;}finally{plain.fill(0);}}}
 hash.update(a.tag);if(hash.digest('hex')!==a.expected)fail('STREAM_ARCHIVE_SHA_MISMATCH');let last;try{last=decipher.final();}catch{fail('STREAM_GCM_AUTHENTICATION_FAILED');}if(last.length)yield last;await finishReader(a.file,a.fh,a.before);
}
class Reader{
 constructor(iterator){this.iterator=iterator[Symbol.asyncIterator]();this.chunk=Buffer.alloc(0);this.offset=0;this.ended=false;}
 async take(n,consume){let remaining=n;while(remaining){if(this.offset===this.chunk.length){const next=await this.iterator.next();if(next.done){this.ended=true;fail('STREAM_PLAINTEXT_TRUNCATED');}this.chunk=next.value;this.offset=0;}const size=Math.min(remaining,this.chunk.length-this.offset),part=this.chunk.subarray(this.offset,this.offset+size);await consume(part);this.offset+=size;remaining-=size;}}
 async bytes(n){const value=Buffer.alloc(n);let position=0;await this.take(n,b=>{b.copy(value,position);position+=b.length;});return value;}
 async finish(){if(this.offset!==this.chunk.length)fail('STREAM_UNDECLARED_TRAILING_DATA');const next=await this.iterator.next();if(!next.done)fail('STREAM_UNDECLARED_TRAILING_DATA');this.ended=true;}
 async close(){if(!this.ended)await this.iterator.return?.();}
}
export async function restoreStreamingV2(i){
 const{l,s,key}=context(i);let archive,reader;
 try{
  disjoint(i.file,i.destination);await assertClosed(i);await noStreamLinks(i.destination);if(await info(i.destination))fail('STREAM_DESTINATION_EXISTS');if(!(await info(dirname(i.destination)))?.isDirectory())fail('STREAM_DESTINATION_PARENT_REQUIRED');
  archive=await archiveHandle(i.file,i.expectedSha256,l);
  // Pass 1 authenticates the ENTIRE archive before any restoration path is created.
  for await(const plain of decryptChunks(archive,key,l,s))plain.fill(0);
  await assertClosed(i);reader=new Reader(decryptChunks(archive,key,l,s));const len=(await reader.bytes(4)).readUInt32BE();if(len<2||len>l.maxMetadataBytes)fail('STREAM_METADATA_LIMIT');
  const encoded=await reader.bytes(len);let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(encoded));}catch{fail('STREAM_METADATA_SCHEMA');}finally{encoded.fill(0);}
  if(!exact(payload,['schema','binding','installation','identity'])||payload.schema!==2||payload.binding!==i.binding)fail('STREAM_BINDING_MISMATCH');
  const total=validateTree(payload.installation,l)+validateTree(payload.identity,l);if(total>l.maxBytes)fail('STREAM_TREE_LIMIT');s.metadataBytes=len;s.totalPayloadBytes=total;
  await mkdir(i.destination,{mode:0o700});await i.maintenance.assertPrivateDestination(i.destination);
  await newJson(join(i.destination,'RESTORE_STARTED.json'),{schema:2,binding:i.binding,archiveSha256:i.expectedSha256,state:'INCOMPLETE_UNTIL_RESTORE_COMPLETE'});
  for(const[tag,t]of[['installation',payload.installation],['profile',payload.identity]]){
   const root=join(i.destination,tag);await mkdir(root,{mode:0o700});
   for(const p of t.directories){const dir=join(root,p);await noStreamLinks(dir);await mkdir(dir,{mode:0o700});}
   for(const f of t.files){await assertClosed(i);const target=join(root,f.path);await noStreamLinks(target);const out=await safeNewFile(target),fileHash=createHash('sha256');
    try{await reader.take(f.bytes,async b=>{fileHash.update(b);await writeAll(out,b);});if(fileHash.digest('hex')!==f.sha256)fail('STREAM_RESTORED_FILE_HASH_MISMATCH');await out.sync();}finally{await out.close();}
   }
  }
  await reader.finish();await assertClosed(i);
  if(!same(await inventoryStreaming(join(i.destination,'installation'),{limits:l}),payload.installation)||!same(await inventoryStreaming(join(i.destination,'profile'),{limits:l}),payload.identity))fail('STREAM_RESTORE_TREE_MISMATCH');
  await assertClosed(i);await newJson(join(i.destination,'RESTORE_COMPLETE.json'),{schema:2,binding:i.binding,archiveSha256:i.expectedSha256,installationDigest:sha(JSON.stringify(payload.installation)),profileDigest:sha(JSON.stringify(payload.identity)),state:'AUTHENTICATED_NEW_DIRECTORY_ONLY',automaticApply:false});
  sample(s);return{format:2,installation:join(i.destination,'installation'),profile:join(i.destination,'profile'),metrics:s};
 }finally{if(reader)await reader.close();if(archive)await archive.fh.close();key.fill(0);}
}

export async function cloneStreamingTree(i){
 const{l,s,key}=context(i); // Shares the mandatory maintenance boundary, key stays memory-only.
 try{disjoint(i.source,i.destination);await assertClosed(i);validateTree(i.expected,l);if(!same(await inventoryStreaming(i.source,{limits:l}),i.expected))fail('STREAM_CLONE_SOURCE_CHANGED');if(await info(i.destination))fail('STREAM_DESTINATION_EXISTS');await mkdir(i.destination,{mode:0o700});await i.maintenance.assertPrivateDestination(i.destination);
  for(const d of i.expected.directories){const target=join(i.destination,d);await noStreamLinks(target);await mkdir(target,{mode:0o700});}
  for(const f of i.expected.files){await assertClosed(i);const out=await safeNewFile(join(i.destination,f.path));let actual;try{actual=await consumeFile(join(i.source,f.path),l,s,b=>writeAll(out,b));await out.sync();}finally{await out.close();}if(actual.sha256!==f.sha256||actual.bytes!==f.bytes)fail('STREAM_CLONE_SOURCE_CHANGED');}
  await assertClosed(i);if(!same(await inventoryStreaming(i.source,{limits:l}),i.expected)||!same(await inventoryStreaming(i.destination,{limits:l}),i.expected))fail('STREAM_CLONE_TREE_MISMATCH');return{tree:i.expected,metrics:s};
 }finally{key.fill(0);}
}
