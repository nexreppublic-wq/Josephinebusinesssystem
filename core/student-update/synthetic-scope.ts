import {lstat,readFile,open,rename,writeFile} from 'node:fs/promises';
import {resolve,relative,dirname,join,isAbsolute,sep} from 'node:path';
import {randomUUID} from 'node:crypto';

export function ownedPath(root:string,path:string){
  const base=resolve(root),target=resolve(path),delta=relative(base,target);
  if(!delta||isAbsolute(delta)||delta==='..'||delta.startsWith('..'+sep))throw new Error('SYNTHETIC_PATH_OUTSIDE_WORKSPACE');
  return target;
}
export function disjointSyntheticPaths(paths:readonly string[]){
  const values=paths.map(p=>resolve(p).toLowerCase());
  for(let i=0;i<values.length;i++)for(let j=i+1;j<values.length;j++){
    const a=values[i]!,b=values[j]!,ab=relative(a,b),ba=relative(b,a);
    if(!ab||!isAbsolute(ab)&&ab!=='..'&&!ab.startsWith('..'+sep)||!isAbsolute(ba)&&ba!=='..'&&!ba.startsWith('..'+sep))throw new Error('SYNTHETIC_PATHS_OVERLAP');
  }
}
export async function noLinks(path:string){
  let current=resolve(path);
  for(;;){const s=await lstat(current);if(s.isSymbolicLink()||s.isFile()&&s.nlink!==1)throw new Error('SYNTHETIC_LINK_FORBIDDEN');const parent=dirname(current);if(parent===current)break;current=parent;}
}
export async function syntheticWorkspace(workspace:string){
  await noLinks(workspace);const file=join(resolve(workspace),'.nexrep-synthetic-workspace.json');await noLinks(file);
  const marker=JSON.parse(await readFile(file,'utf8'));
  if(marker.syntheticOnly!==true||typeof marker.fixtureId!=='string'||! /^[a-f0-9-]{36}$/.test(marker.fixtureId))throw new Error('SYNTHETIC_WORKSPACE_REQUIRED');
  return {workspace:resolve(workspace),fixtureId:marker.fixtureId as string};
}
/** Explicit profile only; reject inherited/default/foreign paths BEFORE reading identity.
 * This is a fixture envelope, never a usable License installation or activation. */
export async function assertSyntheticIdentityScope(workspace:string,profile:string|undefined){
  const scope=await syntheticWorkspace(workspace);
  if(!profile||!isAbsolute(profile))throw new Error('EXPLICIT_SYNTHETIC_PROFILE_REQUIRED');
  const root=ownedPath(scope.workspace,profile);await noLinks(root);
  const markerPath=join(root,'.nexrep-synthetic-profile.json');await noLinks(markerPath);
  const marker=JSON.parse(await readFile(markerPath,'utf8'));
  if(marker.syntheticOnly!==true||marker.fixtureId!==scope.fixtureId)throw new Error('SYNTHETIC_PROFILE_OWNERSHIP_REQUIRED');
  const identityPath=join(root,'installation.json');await noLinks(identityPath);
  const identity=JSON.parse(await readFile(identityPath,'utf8'));
  if(identity.syntheticOnly!==true||identity.fixtureId!==scope.fixtureId||identity.installationId!==`synthetic-${scope.fixtureId}`
    ||Object.keys(identity).sort().join(',')!=='fixtureId,installationId,syntheticOnly')throw new Error('NON_SYNTHETIC_IDENTITY_REJECTED');
  return {...scope,profile:root};
}
export async function syntheticChildEnvironment(workspace:string,profile:string|undefined){
  const scope=await assertSyntheticIdentityScope(workspace,profile);
  const environment:NodeJS.ProcessEnv={STUDENT_LICENSE_PROFILE:scope.profile,NEXREP_SYNTHETIC_WORKSPACE:scope.workspace};
  for(const name of ['PATH','Path','SystemRoot','TEMP','TMP'])if(process.env[name])environment[name]=process.env[name];
  return environment; // No API keys, LOCALAPPDATA, HOME, credentials, or inherited provider settings.
}
export async function writeDurableJson(path:string,value:unknown){
  const temporary=path+'.'+randomUUID()+'.tmp';const fd=await open(temporary,'wx',0o600);
  try{await fd.writeFile(JSON.stringify(value));await fd.sync();}finally{await fd.close();}
  await rename(temporary,path);
}
/** Retain lock receipts rather than deleting evidence. Dead-owner recovery is explicit.
 * A live/unknown PID never gets stolen; the protected state must handle ambiguity. */
export async function exclusiveSyntheticOperation<T>(workspace:string,name:string,action:()=>Promise<T>,recoverDeadOwner=false):Promise<T>{
  await syntheticWorkspace(workspace);if(!/^[a-z-]+$/.test(name))throw new Error('SYNTHETIC_LOCK_NAME_INVALID');
  const path=join(workspace,`.${name}.lock`);
  try{await writeFile(path,JSON.stringify({pid:process.pid}),{flag:'wx'});}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    await noLinks(path);const old=JSON.parse(await readFile(path,'utf8'));
    if(!recoverDeadOwner||!Number.isSafeInteger(old.pid)||old.pid<=0)throw new Error('SYNTHETIC_OPERATION_LOCKED');
    let dead=false;try{process.kill(old.pid,0);}catch(e){dead=(e as NodeJS.ErrnoException).code==='ESRCH';}
    if(!dead)throw new Error('SYNTHETIC_OPERATION_LOCKED');
    await rename(path,path+'.abandoned-'+randomUUID());return exclusiveSyntheticOperation(workspace,name,action,false);
  }
  try{return await action();}finally{await rename(path,path+'.closed-'+randomUUID());}
}
