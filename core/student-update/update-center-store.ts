import {open,readFile,lstat,mkdir,rename} from 'node:fs/promises';import {join,dirname,isAbsolute} from 'node:path';import {randomUUID} from 'node:crypto';import {z} from 'zod';
import {noLinks,writeDurableJson} from './synthetic-scope.js';import type {UpdateCenterPorts} from './update-center.js';
const state=z.object({schema:z.literal(1),bindingSha256:z.string().regex(/^[a-f0-9]{64}$/),revision:z.number().int().nonnegative(),planSha256:z.string().regex(/^[a-f0-9]{64}$/).nullable(),backupSha256:z.string().regex(/^[a-f0-9]{64}$/).nullable(),status:z.enum(['IDLE','CHECKED','BLOCKED','PREPARING','PREPARED','HANDED_OFF'])}).strict();
/** State is outside official Core, requires no SQL schema migration and is bound
 * to one student workspace. Unknown/stale locks require review, never deletion. */
export function updateCenterFileStore(directory:string,bindingSha256:string){
 if(!isAbsolute(directory)||!/^[a-f0-9]{64}$/.test(bindingSha256))throw Error('UPDATE_STORE_BINDING_REQUIRED');
 async function readState(creating=false){
  try{await noLinks(directory);const p=join(directory,'state.json');await noLinks(p);const s=await lstat(p);if(s.size>8192)throw Error('UPDATE_STORE_LIMIT');const value=state.parse(JSON.parse(await readFile(p,'utf8')));if(value.bindingSha256!==bindingSha256)throw Error('UPDATE_STORE_FOREIGN_WORKSPACE');return value;}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;let exists=true;try{await lstat(directory);}catch(m){if((m as NodeJS.ErrnoException).code==='ENOENT')exists=false;else throw m;}if(exists&&!creating)throw Error('UPDATE_STORE_STATE_MISSING_REQUIRES_REVIEW');return state.parse({schema:1,bindingSha256,revision:0,planSha256:null,backupSha256:null,status:'IDLE'});}
 }
 const loadState=()=>readState();
 const saveState:UpdateCenterPorts['saveState']=async(expected,next)=>{
  await noLinks(dirname(directory));let creating=false;try{await mkdir(directory,{mode:0o700});creating=true;}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}await noLinks(directory);
  const lock=join(directory,'.state.lock'),fd=await open(lock,'wx',0o600);await fd.writeFile(JSON.stringify({pid:process.pid}));await fd.close();
  let valid=false;try{const old=await readState(creating);if(old.revision!==expected){valid=true;throw Error('UPDATE_STATE_CONFLICT');}const value=state.parse({...next,schema:1,bindingSha256,revision:old.revision+1});await writeDurableJson(join(directory,'state.json'),value);valid=true;return value.revision;}
  finally{if(valid)await rename(lock,join(directory,'.state-lock-closed-'+randomUUID()));}
 };return {loadState,saveState};
}
