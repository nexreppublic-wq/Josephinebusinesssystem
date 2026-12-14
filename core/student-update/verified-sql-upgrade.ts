import {createHash} from 'node:crypto';
import {readFile,lstat} from 'node:fs/promises';
import {join,resolve,relative} from 'node:path';
import type {ApplicationDatabase,SqlExecutor} from '../../database/database.js';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';
import {migrationChecksumMatches} from '../../database/migration-checksum.js';
import {executeSyntheticUpgrade} from './synthetic-upgrade-executor.js';
import {verifyOfficialRelease,type OfficialRelease} from './release-lifecycle.js';
import {trustedReleasePublicKey,type ReleaseTrustAnchor} from './release-trust.js';
import {isStudentOwnedPath} from './upgrade-preflight.js';

const sha=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
type SignedRelease={release:OfficialRelease;signature:string};
type TableInvariant={name:string;columns:string[];digest:string};
const quote=(id:string)=>'"'+id.replaceAll('"','""')+'"';
async function rowsDigest(db:SqlExecutor,table:string,columns:string[]){
  // PostgreSQL text preserves numeric precision; never round through JS JSON numbers.
  const rows=await db.query(`SELECT row_to_json(t)::text AS row FROM (SELECT ${columns.map(quote).join(',')} FROM ${quote(table)}) t ORDER BY row_to_json(t)::text`);
  return sha(JSON.stringify(rows.rows));
}
async function invariants(db:SqlExecutor):Promise<TableInvariant[]>{
  const tables=(await db.query<{table_name:string}>(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name<>'schema_migrations' ORDER BY table_name`)).rows;
  const result=[];for(const {table_name:name} of tables){const columns=(await db.query<{column_name:string}>(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,[name])).rows.map(r=>r.column_name);result.push({name,columns,digest:await rowsDigest(db,name,columns)});}return result;
}
async function verifyRows(db:ApplicationDatabase,expected:TableInvariant[]){
  for(const table of expected)if(await rowsDigest(db,table.name,table.columns)!==table.digest)return false;return true;
}
/** Only a caller-owned, marked offline installation. No live DB/OS updater or
 * Railway deployment entry point. SQL bytes come from the signed release, never
 * caller-supplied executable callbacks. Entire original installation stays intact. */
export async function upgradeOfflineSqlInstallation(input:{workspace:string;source:string;database:ApplicationDatabase;databaseRelativePath?:string;installed:SignedRelease;catalog:SignedRelease[];targetId:string;trustAnchor:ReleaseTrustAnchor;payload:ReadonlyMap<string,Uint8Array>;failAfterCore?:boolean}){
  const workspace=resolve(input.workspace),source=resolve(input.source),delta=relative(workspace,source);
  if(!delta||delta.startsWith('..')||delta.includes(':'))throw new Error('OFFLINE_INSTALLATION_SCOPE_REQUIRED');
  const workspaceMarker=JSON.parse(await readFile(join(workspace,'.nexrep-synthetic-workspace.json'),'utf8'));
  const marker=JSON.parse(await readFile(join(source,'.nexrep-synthetic-fixture.json'),'utf8'));
  if(!workspaceMarker.syntheticOnly||!marker.syntheticOnly||workspaceMarker.fixtureId!==marker.fixtureId||marker.writerStopped!==true)throw new Error('OFFLINE_WRITER_OWNERSHIP_REQUIRED');
  const dbRelative=input.databaseRelativePath??'storage/runtime-db';
  if(!/^(?:storage|database\/runtime)\/[A-Za-z0-9_/-]+$/.test(dbRelative)||dbRelative.split('/').some(p=>!p||p==='..'||p==='.'))throw new Error('OFFLINE_DB_PATH_INVALID');
  const dbDirectory=join(source,dbRelative);let cursor=source;for(const part of dbRelative.split('/')){cursor=join(cursor,part);if((await lstat(cursor)).isSymbolicLink())throw new Error('OFFLINE_DB_LINK_FORBIDDEN');}
  const key=trustedReleasePublicKey(input.trustAnchor);
  const installed=verifyOfficialRelease(input.installed.release,input.installed.signature,key);
  const catalog=input.catalog.map(s=>verifyOfficialRelease(s.release,s.signature,key));
  const target=catalog.find(r=>r.releaseId===input.targetId);if(!target)throw new Error('UPGRADE_TARGET_NOT_IN_CATALOG');
  if(target.files.some(f=>isStudentOwnedPath(f.path)))throw new Error('RELEASE_CONTAINS_STUDENT_DATA');
  // Every historical migration is authenticated, and the DB must be its exact prefix.
  const migrations=target.migrationDigests??[],old=installed.migrationDigests??[];
  if(JSON.stringify(target.migrations)!==JSON.stringify(migrations.map(m=>m.id))||JSON.stringify(installed.migrations)!==JSON.stringify(old.map(m=>m.id)))throw new Error('SIGNED_SQL_INVENTORY_REQUIRED');
  const sql=new Map<string,string>();
  for(const m of migrations){const path=`database/migrations/${m.id}.up.sql`,bytes=input.payload.get(path);
    if(!bytes||sha(bytes)!==m.sha256||target.files.find(f=>f.path===path)?.sha256!==m.sha256)throw new Error('SIGNED_SQL_SOURCE_MISMATCH');
    sql.set(m.id,Buffer.from(bytes).toString('utf8'));
  }
  const applied=(await input.database.query<{version:string;checksum_sha256:string}>('SELECT version,checksum_sha256 FROM schema_migrations ORDER BY version')).rows;
  if(applied.length!==old.length||applied.some((m,i)=>m.version!==old[i]?.id||!migrationChecksumMatches(m.checksum_sha256,sql.get(m.version)??'')))throw new Error('INSTALLED_DB_MIGRATION_MISMATCH');
  const before=await input.database.transaction(async tx=>{await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');return invariants(tx);});
  // Flush and physically close the managed writer before the existing file backup.
  // Other OS processes are not locked by this offline-only API; real quiescence is
  // a separate platform acceptance gate.
  await input.database.close();
  const verifyBusinessData=async(root:string)=>{const db=await PGliteDatabase.persistent(join(root,dbRelative));try{return await verifyRows(db,before);}finally{await db.close();}};
  const handlers=new Map(migrations.slice(old.length).map(m=>[m.id,{sha256:m.sha256,run:async(root:string)=>{
    const db=await PGliteDatabase.persistent(join(root,dbRelative));try{
      const current=(await db.query<{version:string}>('SELECT version FROM schema_migrations ORDER BY version')).rows.map(r=>r.version);
      const index=migrations.findIndex(x=>x.id===m.id);
      if(JSON.stringify(current)!==JSON.stringify(migrations.slice(0,index).map(x=>x.id)))throw new Error('SQL_MIGRATION_ORDER_MISMATCH');
      await db.transaction(async tx=>{await tx.exec(sql.get(m.id)!);await tx.query('INSERT INTO schema_migrations(version,checksum_sha256) VALUES($1,$2)',[m.id,m.sha256]);});
      if(!await verifyRows(db,before))throw new Error('SQL_MIGRATION_CHANGED_STUDENT_DATA');
      const history=(await db.query<{version:string;checksum_sha256:string}>('SELECT version,checksum_sha256 FROM schema_migrations ORDER BY version')).rows;
      if(history.length!==index+1||history.some((r,i)=>r.version!==migrations[i]?.id||!migrationChecksumMatches(r.checksum_sha256,sql.get(r.version)??'')))throw new Error('SQL_MIGRATION_HISTORY_CHANGED');
    }finally{await db.close();}
  }}]));
  const result=await executeSyntheticUpgrade({...input,migrations:handlers,appliedMigrations:[...old],targetMigrations:[...migrations],verifyBusinessData});
  return {...result,writerClosedBeforeBackup:true,authenticatedSqlSources:true,preservedApplicationTables:before.length,activationKind:'ISOLATED_POINTER_ONLY' as const};
}
