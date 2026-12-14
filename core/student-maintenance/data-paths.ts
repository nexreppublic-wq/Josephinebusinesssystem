import {existsSync,lstatSync,realpathSync} from 'node:fs';
import {resolve,isAbsolute,relative,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const programRoot=fileURLToPath(new URL('../../',import.meta.url));
const inside=(a:string,b:string)=>{const p=relative(a,b);return !p||!isAbsolute(p)&&p!=='..'&&!p.startsWith('../')&&!p.startsWith('..\\');};
/** Opt-in by the versioned desktop launcher. Legacy V8 and Cloud defaults stay
 * unchanged. A missing override is never an instruction to move old data. */
export function studentStorageRoot(environment:NodeJS.ProcessEnv=process.env,root=programRoot){
  const value=environment.NEXREP_STUDENT_STORAGE_ROOT;
  if(value===undefined)return resolve(root,'storage');
  if(!value||!isAbsolute(value))throw Error('STUDENT_STORAGE_PATH_INVALID');
  const target=resolve(value);
  if(inside(root,target)||inside(target,root)||target.startsWith('\\\\')||target.split(/[\\/]/).some(p=>/^(?:OneDrive(?:-|\s|$)|Mobile Documents$|CloudStorage$)/i.test(p)))throw Error('STUDENT_STORAGE_PATH_UNSAFE');
  for(let p=target;;p=dirname(p)){
    if(existsSync(p)){const s=lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||realpathSync(p)!==p)throw Error('STUDENT_STORAGE_LINK_REJECTED');}
    if(dirname(p)===p)break;
  }
  return target;
}
