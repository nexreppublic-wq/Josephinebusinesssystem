import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import type {SqlExecutor} from '../../database/database.js';
import {migrationChecksumMatches} from '../../database/migration-checksum.js';

export interface CloudReleaseMigration {id:string;sql:string}
/** Release-local public SQL only. The actual upgrade executor still requires the
 * signed release inventory; startup is never a substitute migration authority. */
export async function readCloudReleaseMigrations(directory:string):Promise<CloudReleaseMigration[]>{
  const names=(await readdir(directory)).filter(n=>n.endsWith('.up.sql')).sort();
  return Promise.all(names.map(async n=>({id:n.slice(0,-7),sql:await readFile(join(directory,n),'utf8')})));
}
/** Existing-volume startup is READ ONLY: no exec, seed or migrate callback.
 * Both F storage preparation and business startup must use this same gate. */
export async function verifyCloudStartupSchema(db:Pick<SqlExecutor,'query'>,expected:readonly CloudReleaseMigration[]){
  if(!expected.length||expected.some((m,i)=>!/^\d{4}[a-zA-Z0-9_-]*$/.test(m.id)||!m.sql||i>0&&m.id<=expected[i-1]!.id))throw new Error('CLOUD_RELEASE_MIGRATION_INVENTORY_INVALID');
  const rows=(await db.query<{version:string;checksum_sha256:string}>('SELECT version,checksum_sha256 FROM schema_migrations ORDER BY version')).rows;
  if(rows.length>expected.length||rows.some((m,i)=>m.version!==expected[i]?.id||!migrationChecksumMatches(m.checksum_sha256,expected[i]!.sql)))throw new Error('CLOUD_SCHEMA_INTEGRITY_CONFLICT');
  if(rows.length!==expected.length)throw new Error('CLOUD_SIGNED_OFFLINE_UPGRADE_REQUIRED');
  return {status:'VERIFIED' as const,migrationCount:rows.length,applied:[] as string[],skipped:rows.map(r=>r.version),
    inventorySha256:createHash('sha256').update(JSON.stringify(expected.map(m=>({id:m.id,sha256:createHash('sha256').update(m.sql).digest('hex')})))).digest('hex'),startupExecutedMigrations:0 as const};
}
