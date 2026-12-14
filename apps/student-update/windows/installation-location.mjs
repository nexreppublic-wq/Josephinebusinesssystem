// Bounded metadata only. Never executes installed code, reads a DB/profile,
// compares student data contents, deletes an old copy or chooses the newest.
import {lstat} from 'node:fs/promises';import {resolve,join,basename,dirname} from 'node:path';
async function present(p){try{const s=await lstat(p);if(s.isSymbolicLink())throw Error('UPDATER_LOCATION_LINK_REQUIRES_REVIEW');return s;}catch(e){if(e.code==='ENOENT')return null;throw e;}}
export async function inspectUpgradeLocation({source,databaseRelativePath,oneDriveRoots=[],environment={}}){
 source=resolve(source);if(oneDriveRoots.length>3)throw Error('UPDATER_LOCATION_SCOPE_EXCEEDED');
 if(!/^storage\/[A-Za-z0-9_-]+$/.test(databaseRelativePath))throw Error('UPDATER_DATABASE_LOCATION_INVALID');
 for(const key of ['DATABASE_URL','DATABASE_PATH','PGLITE_DATA_DIR','STUDENT_DATA_ROOT'])if(environment[key])throw Error('UPDATER_EXTERNAL_DATABASE_REVIEW_REQUIRED');
 if(source.split(/[\\/]/).some(p=>/^OneDrive(?:\s|$|-)/i.test(p)))throw Error('UPDATER_ONEDRIVE_SOURCE_REVIEW_REQUIRED');
 // Source selection must not silently disagree with an explicitly supplied
 // running-root hint; writer process/locks are checked separately at close.
 if(environment.NEXREP_RUNNING_ROOT&&resolve(environment.NEXREP_RUNNING_ROOT)!==source)throw Error('UPDATER_RUNNING_ROOT_MISMATCH');
 const names=[...new Set([basename(source),'Student-AI-Business-System','AI-Business-System','student-clean-export-v7-verified'])];
 const roots=new Set([source]);for(const root of oneDriveRoots){if(!root)continue;for(const name of names){roots.add(resolve(root,name));roots.add(resolve(root,'Desktop',name));}}
 const duplicates=[];for(const root of roots){if(root===source)continue;const s=await present(root);if(!s)continue;if(!s.isDirectory())throw Error('UPDATER_LOCATION_KIND_UNKNOWN');
  if(await present(join(root,'START.mjs'))||await present(join(root,'.student-export-manifest.json')))duplicates.push(root);
 }
 if(duplicates.length)throw Error('UPDATER_DUPLICATE_ONEDRIVE_COPY_REVIEW_REQUIRED');
 const databases=[];for(const p of new Set([databaseRelativePath,'storage/development-postgres','storage/production-postgres','storage/runtime-db'])){const s=await present(join(source,p));if(s){if(!s.isDirectory())throw Error('UPDATER_DATABASE_LOCATION_INVALID');databases.push(p);}}
 if(databases.length!==1||databases[0]!==databaseRelativePath)throw Error('UPDATER_DATABASE_SELECTION_REVIEW_REQUIRED');
 return {status:'BOUNDED_LOCATION_CHECK_PASS',source,databaseRelativePath,checkedRoots:roots.size,databaseContentsRead:false,allWritersStopped:false,
  directoryDiscovery:'BOUNDED_NOT_FULL_DISK_SCAN',extensions:'SEPARATE_THREE_WAY_AND_UNKNOWN_EXTENSION_STOP_GATE',parent:dirname(source)};
}
