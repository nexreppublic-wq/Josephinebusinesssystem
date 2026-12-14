import {businessProjection,projectedBusinessDigest,verifyMigrationPrefix,type BusinessProjection} from './desktop-signed-migration.js';
import {readFile,lstat,readdir} from 'node:fs/promises';import {join,isAbsolute,dirname,basename} from 'node:path';import {createHash} from 'node:crypto';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {noLinks} from '../../../core/student-update/synthetic-scope.js';
import type {DesktopMaintenancePort} from '../../../core/student-update/desktop-lifecycle.js';
import {PGliteDatabase} from '../../../database/dev/pglite-database.js';import {windowsQuiescence} from './os-gate.js';
import {migrationChecksumMatches} from '../../../database/migration-checksum.js';
const exec=promisify(execFile),hash=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
export interface DesktopClosedTool {path:string;sha256:string;version:string;compatibilityEvidenceSha256:string;supportFiles?:readonly {name:string;sha256:string}[]|undefined}
/** Native PostgreSQL tool is independently reviewed/pinned. Never install or
 * search for a binary, open the original DB, repair WAL or guess a CRC offset. */
export async function verifyClosedDesktopDatabase(directory:string,pin:DesktopClosedTool){
 if(!isAbsolute(pin.path)||!/^pg_controldata \(PostgreSQL\) 18(?:\.\d+)?$/.test(pin.version)||![pin.sha256,pin.compatibilityEvidenceSha256].every(v=>/^[a-f0-9]{64}$/.test(v)))throw Error('DESKTOP_CLOSED_TOOL_NOT_REVIEWED');
 await noLinks(directory);await noLinks(pin.path);if(hash(await readFile(pin.path))!==pin.sha256)throw Error('DESKTOP_CLOSED_TOOL_CHANGED');
 const toolFiles=[{name:basename(pin.path),sha256:pin.sha256},...(pin.supportFiles??[])];if(toolFiles.length>128||new Set(toolFiles.map(f=>f.name.toLowerCase())).size!==toolFiles.length)throw Error('DESKTOP_CLOSED_TOOL_INVENTORY_INVALID');
 const names=await readdir(dirname(pin.path));if(names.length!==toolFiles.length)throw Error('DESKTOP_CLOSED_TOOL_UNREVIEWED_FILE');for(const f of toolFiles){if(!/^[A-Za-z0-9_.-]+$/.test(f.name)||! /^[a-f0-9]{64}$/.test(f.sha256))throw Error('DESKTOP_CLOSED_TOOL_INVENTORY_INVALID');const p=join(dirname(pin.path),f.name);await noLinks(p);if(!(await lstat(p)).isFile()||hash(await readFile(p))!==f.sha256)throw Error('DESKTOP_CLOSED_TOOL_SUPPORT_CHANGED');}
 for(const f of ['postmaster.pid','backup_label','recovery.signal','standby.signal']){try{await lstat(join(directory,f));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')continue;throw e;}throw Error('DESKTOP_DATABASE_NOT_CLOSED');}
 if((await readFile(join(directory,'PG_VERSION'),'utf8')).trim()!=='18')throw Error('DESKTOP_DATABASE_ENGINE_UNRECOGNIZED');
 const control=join(directory,'global/pg_control');await noLinks(control);const before=await readFile(control);if(before.length!==8192)throw Error('DESKTOP_CLOSED_CONTROL_INVALID');
 const env:NodeJS.ProcessEnv={LC_ALL:'C',LANG:'C'};if(process.env.SystemRoot)env.SystemRoot=process.env.SystemRoot;
 const version=await exec(pin.path,['--version'],{env,cwd:dirname(pin.path),timeout:10000,windowsHide:true,maxBuffer:32768}),result=await exec(pin.path,['-D',directory],{env,cwd:dirname(pin.path),timeout:10000,windowsHide:true,maxBuffer:32768});
 const field=(name:string)=>result.stdout.split(/\r?\n/).filter(s=>s.startsWith(name+':')).map(s=>s.slice(name.length+1).trim());
 if(version.stderr.trim()||version.stdout.trim()!==pin.version||result.stderr.trim()||JSON.stringify(field('Database cluster state'))!=='["shut down"]'||JSON.stringify(field('pg_control version number'))!=='["1800"]'||!before.equals(await readFile(control))||hash(await readFile(pin.path))!==pin.sha256)throw Error('DESKTOP_CLEAN_SHUTDOWN_NOT_PROVEN');
 version.stdout='';result.stdout='';return hash(before);
}
const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';
/** Full logical digests remain in RAM; neither table contents nor profiles are logged. */
export async function restoredDesktopDigest(root:string,databaseRelativePath:string,expectedMigrations?:readonly {id:string;sha256:string}[]){
 const directory=join(root,databaseRelativePath);await noLinks(directory);await lstat(join(directory,'PG_VERSION'));
 const db=await PGliteDatabase.persistent(directory);
 try{return await db.transaction(async tx=>{
  await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  if(expectedMigrations){const rows=(await tx.query<{version:string;checksum_sha256:string}>('SELECT version,checksum_sha256 FROM schema_migrations ORDER BY version')).rows;if(rows.length!==expectedMigrations.length)throw Error('DESKTOP_DB_MIGRATION_PREFIX_MISMATCH');for(let n=0;n<rows.length;n++){const item=expectedMigrations[n]!;if(!/^\d{4}_[A-Za-z0-9_-]+$/.test(item.id)||rows[n]!.version!==item.id)throw Error('DESKTOP_DB_MIGRATION_PREFIX_MISMATCH');const p=join(root,'database/migrations',item.id+'.up.sql');await noLinks(p);const bytes=await readFile(p);if(hash(bytes)!==item.sha256||!migrationChecksumMatches(rows[n]!.checksum_sha256,bytes.toString()))throw Error('DESKTOP_DB_MIGRATION_CHECKSUM_MISMATCH');}}
  const tables=(await tx.query<{table_name:string}>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name<>'schema_migrations' ORDER BY table_name")).rows;
  const digests=[];for(const {table_name} of tables){const r=await tx.query(`SELECT row_to_json(t)::text AS row FROM (SELECT * FROM ${quote(table_name)}) t ORDER BY row_to_json(t)::text`);digests.push([table_name,hash(JSON.stringify(r.rows))]);}
  return hash(JSON.stringify(digests));
 });}finally{await db.close();}
}
export function createDesktopMaintenance(input:{source:string;profile:string;databaseRelativePath:string;bindingSha256:string;tool:DesktopClosedTool;expectedMigrations:readonly {id:string;sha256:string}[];targetMigrations?:readonly {id:string;sha256:string}[];
 // Provisioned by the reviewed bootstrap, never a boolean supplied over HTTP.
 assertAllWritersStopped():Promise<void>;assertPrivateDestination(path:string):Promise<void>;
}):DesktopMaintenancePort{
 let projection:BusinessProjection|undefined;
 let receipt:{bindingSha256:string}|undefined,control:string|undefined,expectedData:string|undefined,switching=false;
 return {
  async closeAndFence(){await input.assertAllWritersStopped();await windowsQuiescence(input.source);await windowsQuiescence(input.profile);control=await verifyClosedDesktopDatabase(join(input.source,input.databaseRelativePath),input.tool);receipt=Object.freeze({bindingSha256:input.bindingSha256});return receipt;},
  async assertStillClosed(r){if(r!==receipt)throw Error('DESKTOP_MAINTENANCE_RECEIPT_INVALID');await input.assertAllWritersStopped();try{await lstat(input.source);}catch(e){if(switching&&(e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}await windowsQuiescence(input.source);const current=await verifyClosedDesktopDatabase(join(input.source,input.databaseRelativePath),input.tool);if(!switching&&current!==control)throw Error('DESKTOP_SOURCE_DATABASE_CHANGED');},
  async verifyRestored(root){
   if(!input.targetMigrations||JSON.stringify(input.targetMigrations)===JSON.stringify(input.expectedMigrations)){const digest=await restoredDesktopDigest(root,input.databaseRelativePath,input.expectedMigrations);if(expectedData&&expectedData!==digest)throw Error('DESKTOP_RESTORED_BUSINESS_DATA_CHANGED');expectedData??=digest;return;}
   const directory=join(root,input.databaseRelativePath);await noLinks(directory);await lstat(join(directory,'PG_VERSION'));const db=await PGliteDatabase.persistent(directory);
   try{const count=(await db.query('SELECT version FROM schema_migrations')).rowCount;
    const pins=count===input.expectedMigrations.length?input.expectedMigrations:input.targetMigrations;
    await verifyMigrationPrefix(db,root,pins);
    // First proof must be the original schema. Only its exact columns form the
    // preservation projection; appended default columns/new empty tables are legal.
    if(!projection){if(pins!==input.expectedMigrations)throw Error('DESKTOP_ORIGINAL_RESTORE_PROOF_REQUIRED');projection=await businessProjection(db);}
    const digest=await projectedBusinessDigest(db,projection);if(expectedData&&expectedData!==digest)throw Error('DESKTOP_RESTORED_BUSINESS_DATA_CHANGED');expectedData??=digest;
   }finally{await db.close();}
  },
  assertPrivateDestination:input.assertPrivateDestination,
  beginFileSwitch(){if(!receipt)throw Error('DESKTOP_MAINTENANCE_RECEIPT_INVALID');switching=true;},
 };
}
