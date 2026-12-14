import {lstat,readFile} from 'node:fs/promises';import {resolve,join,dirname} from 'node:path';
/** Read-only startup gate. It runs before License, DB, migrations or providers.
 * A missing state is an old/new untouched installation, not an auto-init request. */
export async function assertStudentUpdateAdmission(root){
 if(typeof root!=='string'||!root)throw Error('UPDATE_STARTUP_ROOT_REQUIRED');
 let cursor=resolve(root);for(;;){const s=await lstat(cursor);if(s.isSymbolicLink())throw Error('UPDATE_STARTUP_LINK_REJECTED');const parent=dirname(cursor);if(parent===cursor)break;cursor=parent;}
 for(const name of ['config','config/student-update']){cursor=join(resolve(root),name);try{const s=await lstat(cursor);if(!s.isDirectory()||s.isSymbolicLink())throw Error('UPDATE_STARTUP_CONTROL_INVALID');}catch(e){if(e.code==='ENOENT')return;throw e;}}
 try{await lstat(join(resolve(root),'config/student-update/.admission.lock'));throw Error('STUDENT_UPDATE_IN_PROGRESS_DO_NOT_START');}catch(e){if(e.code!=='ENOENT')throw e;}
 const file=join(resolve(root),'config/student-update/fence.json');let s;try{s=await lstat(file);}catch(e){if(e.code==='ENOENT')return;throw e;}
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>8192)throw Error('UPDATE_STARTUP_CONTROL_INVALID');
 const value=JSON.parse(await readFile(file,'utf8'));
 if(value.schema!==1||value.state!=='RUNNING'||!/^[a-f0-9]{64}$/.test(value.bindingSha256??''))throw Error('STUDENT_UPDATE_IN_PROGRESS_DO_NOT_START');
}
