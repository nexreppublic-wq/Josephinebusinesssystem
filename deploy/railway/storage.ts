import { randomUUID, createHash } from 'node:crypto';
import { inspectCloudExtensionLayout, cloudVolumeBindingSha256 } from '../../core/student-update/cloud-extension-layout.js';
import { readCloudReleaseMigrations, verifyCloudStartupSchema } from '../../core/student-update/cloud-startup-schema.js';
import { PersistentCloudMaintenanceFence } from '../../core/student-update/persistent-cloud-fence.js';
import { CloudWriterRegistry } from '../../core/student-update/cloud-writer-registry.js';
import { F_CLOUD_WRITERS } from '../../apps/dashboard/student-cloud-joint-entry.js';
import type { CloudLicensePort } from '../../core/student-update/cloud-coordination.js';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ApplicationDatabase } from '../../database/database.js';
import { PGliteDatabase } from '../../database/dev/pglite-database.js';
import { applyDevelopmentMigrations, applyPortableSeed } from '../../database/dev/migration-runner.js';
import { DeploymentConfigurationService } from '../../core/deployment-config/configuration.js';
import { migrationChecksumMatches } from '../../database/migration-checksum.js';
import { verifyProductionDatabase } from '../../apps/dashboard/production-server.js';
import { LocalPrivateFilesystemAdapter } from '../../integrations/storage/local-filesystem.adapter.js';
import { DeploymentError, type DeploymentConfiguration } from './config.mjs';
import { fileURLToPath } from 'node:url';
import { initializeFreshClassroomBookingBaseline, verifyClassroomBookingBaseline } from './classroom/baseline.js';
import { requireFirstInitializationMemory } from './memory-gate.mjs';

type VolumeMarker = { version: 2; projectId: string; environmentId: string; serviceId: string; volumeId: string; state: 'INITIALIZING' | 'READY' };
export type StudentStorageInitializationStage = 'STORAGE_MARKER'|'STORAGE_DIRECTORIES'|'STORAGE_DATABASE_OPEN'|'STORAGE_MIGRATIONS'|'STORAGE_SEED'|'STORAGE_CONFIGURATION'|'STORAGE_BOOKING_BASELINE'|'STORAGE_DATABASE_VERIFY'|'STORAGE_EXTENSION_LAYOUT'|'STORAGE_CONTROL_PLANE'|'STORAGE_READY';
export type StudentStorageInitializationObserver = (stage: StudentStorageInitializationStage, event: 'BEGIN'|'COMPLETE') => void;
const markerName = 'student-volume.json';
const businessReadyName = 'cloud-business-ready-v1.json';
const migrationsRoot = fileURLToPath(new URL('../../database/migrations/', import.meta.url));
const initializingTopLevel = new Set(['lost+found','license','private-config','database','assets','usage','tmp','extensions','custom','student-extension-map.json','upgrade-control','upgrade-control.next',markerName,`${markerName}.tmp`]);
async function exists(path:string){try{await lstat(path);return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}}
async function safeFile(path:string,maximum=65536){const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>maximum||process.platform!=='win32'&&(s.mode&0o077))throw new DeploymentError('INITIALIZATION_FILE_INVALID');}
async function strictDirectory(path:string){const s=await lstat(path);if(!s.isDirectory()||s.isSymbolicLink()||await realpath(path)!==path||process.platform!=='win32'&&(s.mode&0o077))throw new DeploymentError('PRIVATE_STORAGE_DIRECTORY_INVALID');}
async function ensureDirectory(path:string){if(!await exists(path))await mkdir(path,{mode:0o700});await strictDirectory(path);}
function parseMarker(value:unknown):VolumeMarker{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join()!=='environmentId,projectId,serviceId,state,version,volumeId')throw new DeploymentError('VOLUME_MARKER_INVALID');
  const marker=value as VolumeMarker;
  if(marker.version!==2||!['INITIALIZING','READY'].includes(marker.state)||![marker.projectId,marker.environmentId,marker.serviceId].every(v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v))||typeof marker.volumeId!=='string'||!/^[a-f0-9-]{36}$/.test(marker.volumeId))throw new DeploymentError('VOLUME_MARKER_VERSION_RECOVERY_REQUIRED');
  return marker;
}
async function readMarker(path:string){await safeFile(path,16384);try{return parseMarker(JSON.parse(await readFile(path,'utf8')));}catch(error){if(error instanceof DeploymentError)throw error;throw new DeploymentError('VOLUME_MARKER_INVALID');}}
export async function inspectStudentBusinessReady(config:DeploymentConfiguration,installationId:string){
  const file=join(config.paths.privateConfig,businessReadyName);if(!await exists(file))return false;
  await safeFile(file,16384);let value:any;try{value=JSON.parse(await readFile(file,'utf8'));}catch{throw new DeploymentError('BUSINESS_READY_MARKER_INVALID');}
  const marker=await readMarker(join(config.root,markerName)),keys=Object.keys(value??{}).sort().join();
  if(keys!=='binding,format,installationId,volumeId'||value.format!==1||value.installationId!==installationId||value.volumeId!==marker.volumeId||JSON.stringify(value.binding)!==JSON.stringify({projectId:config.projectId,environmentId:config.environmentId,serviceId:config.serviceId}))throw new DeploymentError('BUSINESS_READY_MARKER_BINDING_MISMATCH');
  return true;
}
export async function markStudentBusinessReady(config:DeploymentConfiguration,installationId:string){
  const marker=await readMarker(join(config.root,markerName));if(marker.state!=='READY')throw new DeploymentError('BUSINESS_READY_VOLUME_NOT_READY');
  await writeOrVerifyJson(join(config.paths.privateConfig,businessReadyName),{format:1,binding:{projectId:config.projectId,environmentId:config.environmentId,serviceId:config.serviceId},installationId,volumeId:marker.volumeId});
}
async function writeOrVerifyJson(path:string,value:unknown){
  const expected=JSON.stringify(value);
  if(!await exists(path)){const f=await open(path,'wx',0o600);try{await f.writeFile(expected);await f.sync();}finally{await f.close();}return;}
  await safeFile(path);let current;try{current=JSON.parse(await readFile(path,'utf8'));}catch{throw new DeploymentError('INITIALIZATION_FILE_INVALID');}
  if(JSON.stringify(current)!==expected)throw new DeploymentError('INITIALIZATION_FILE_CONFLICT');
}
async function verifyFreshOwnerAuth(config: DeploymentConfiguration,initializing=false) {
  if (!(await readdir(config.root)).includes('private-config')) return;
  const privateConfig = config.paths.privateConfig; const root = await lstat(privateConfig);
  if (!root.isDirectory() || root.isSymbolicLink() || await realpath(privateConfig) !== privateConfig) throw new DeploymentError('PRIVATE_STORAGE_DIRECTORY_INVALID');
  const entries = await readdir(privateConfig); if (entries.some(name => name !== 'owner-auth' && !(initializing&&name==='student-extension-writers.json'))) throw new DeploymentError('UNRECOGNIZED_VOLUME_REFUSING_INITIALIZATION');
  if (!entries.length) return;
  const owner = join(privateConfig, 'owner-auth'); const dir = await lstat(owner);
  if (!dir.isDirectory() || dir.isSymbolicLink() || await realpath(owner) !== owner) throw new DeploymentError('PRIVATE_STORAGE_DIRECTORY_INVALID');
  const allowed = new Set(['cloud-owner.json','cloud-owner.next','cloud-owner-claim.lock','owner-recovery-audit.jsonl']);
  if ((await readdir(owner)).some(name => !allowed.has(name))) throw new DeploymentError('UNRECOGNIZED_VOLUME_REFUSING_INITIALIZATION');
}
async function atStage<T>(stage:StudentStorageInitializationStage,code:string,observer:StudentStorageInitializationObserver|undefined,work:()=>Promise<T>){
  observer?.(stage,'BEGIN');let result:T;
  try{result=await work();}catch(error){
    if(error instanceof DeploymentError||error instanceof Error&&/^[A-Z][A-Z0-9_]{1,95}$/.test(error.message))throw error;
    throw new DeploymentError(code);
  }
  observer?.(stage,'COMPLETE');return result;
}

export async function verifyExistingMigrations(database: ApplicationDatabase) {
  const names = (await readdir(migrationsRoot)).filter(name => name.endsWith('.up.sql')).sort();
  const applied = (await database.query<{ version: string; checksum_sha256: string }>('SELECT version, checksum_sha256 FROM schema_migrations ORDER BY version')).rows;
  for (const migration of applied) {
    const name = `${migration.version}.up.sql`;
    if (!names.includes(name)) throw new DeploymentError('UNKNOWN_MIGRATION_RESTORE_MATCHING_RELEASE');
    if (!migrationChecksumMatches(migration.checksum_sha256, await readFile(join(migrationsRoot, name), 'utf8'))) {
      throw new DeploymentError('MIGRATION_CHECKSUM_MISMATCH');
    }
  }
  if (applied.some((item, index) => item.version !== names[index]?.slice(0, -7))) throw new DeploymentError('MIGRATION_HISTORY_NOT_A_PREFIX');
}

export async function inspectStudentVolume(config: DeploymentConfiguration) {
  const stat = await lstat(config.root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(config.root) !== config.root) throw new DeploymentError('VOLUME_DIRECTORY_INVALID');
  const entries = await readdir(config.root);
  if (!entries.includes(markerName)) {
    if (entries.some(name => !['lost+found', 'license', 'private-config'].includes(name))) throw new DeploymentError('UNRECOGNIZED_VOLUME_REFUSING_INITIALIZATION');
    await verifyFreshOwnerAuth(config);
    // A license profile may already exist because the existing client creates its identity first.
    return { fresh: true as const, recovering: false as const };
  }
  const marker=await readMarker(join(config.root,markerName));
  if (marker.projectId !== config.projectId || marker.environmentId !== config.environmentId || marker.serviceId !== config.serviceId) throw new DeploymentError('VOLUME_BELONGS_TO_DIFFERENT_PROJECT_ENVIRONMENT_OR_SERVICE');
  if(marker.state==='INITIALIZING'){
    if(entries.some(name=>!initializingTopLevel.has(name)))throw new DeploymentError('UNRECOGNIZED_VOLUME_REFUSING_INITIALIZATION');
    await verifyFreshOwnerAuth(config,true);
    return{fresh:true as const,recovering:true as const,marker};
  }
  for (const path of Object.values(config.paths)) {
    const child = await lstat(path);
    if (!child.isDirectory() || child.isSymbolicLink() || await realpath(path) !== path) throw new DeploymentError('PRIVATE_STORAGE_DIRECTORY_INVALID');
  }
  if (!(await lstat(join(config.paths.database, 'PG_VERSION'))).isFile()) throw new DeploymentError('DATABASE_MISSING_REFUSING_REPLACEMENT');
  return { fresh: false as const, recovering:false as const, marker };
}

async function ensureControlPlane(config:DeploymentConfiguration,binding:{projectId:string;environmentId:string;serviceId:string;volumeId:string},license:CloudLicensePort){
  const final=join(config.root,'upgrade-control'),next=join(config.root,'upgrade-control.next'),digest=cloudVolumeBindingSha256(binding);
  if(await exists(final)){
    if(await exists(next))throw new DeploymentError('INITIALIZATION_CONTROL_PLANE_CONFLICT');
    const fence=await PersistentCloudMaintenanceFence.openExisting(final,digest,license);await CloudWriterRegistry.openExisting(fence,F_CLOUD_WRITERS);return;
  }
  let fence:PersistentCloudMaintenanceFence;
  if(await exists(next)){
    await strictDirectory(next);fence=await PersistentCloudMaintenanceFence.openExisting(next,digest,license);
    const writers=join(next,'writers-v1');if(await exists(writers))await CloudWriterRegistry.openExisting(fence,F_CLOUD_WRITERS);else await CloudWriterRegistry.initializeNew(fence,F_CLOUD_WRITERS);
  }else{
    fence=await PersistentCloudMaintenanceFence.initializeNew(next,digest,license);await CloudWriterRegistry.initializeNew(fence,F_CLOUD_WRITERS);
  }
  await rename(next,final);
  const opened=await PersistentCloudMaintenanceFence.openExisting(final,digest,license);await CloudWriterRegistry.openExisting(opened,F_CLOUD_WRITERS);
}

// Called only after configuration, physical mount, clean-export and signed-license checks.
export async function prepareStudentStorage(config: DeploymentConfiguration, license: CloudLicensePort, observer?:StudentStorageInitializationObserver) {
  license.assertReady();
  const inspected=await inspectStudentVolume(config),fresh=inspected.fresh;
  const markerPath = join(config.root, markerName);
  let marker: VolumeMarker | undefined;
  if (fresh) {
    marker=inspected.recovering?inspected.marker:{version:2,projectId:config.projectId,environmentId:config.environmentId,serviceId:config.serviceId,volumeId:randomUUID(),state:'INITIALIZING'};
    await atStage('STORAGE_MARKER','STORAGE_MARKER_WRITE_FAILED',observer,()=>writeOrVerifyJson(markerPath,marker));
    await atStage('STORAGE_DIRECTORIES','STORAGE_DIRECTORY_PREPARATION_FAILED',observer,async()=>{for(const path of Object.values(config.paths))await ensureDirectory(path);});
  }
  if (!fresh) {
    const saved = JSON.parse(await readFile(markerPath, 'utf8'));
    await inspectCloudExtensionLayout(config.root, { projectId: config.projectId, environmentId: config.environmentId, serviceId: config.serviceId, volumeId: saved.volumeId });
  }
  const database = await atStage('STORAGE_DATABASE_OPEN','STORAGE_DATABASE_OPEN_FAILED',observer,async()=>{
    if(fresh)await requireFirstInitializationMemory();
    return PGliteDatabase.persistent(config.paths.database);
  });
  try {
    if (!fresh) await verifyExistingMigrations(database);
    const migrations = fresh ? await atStage('STORAGE_MIGRATIONS','STORAGE_MIGRATIONS_FAILED',observer,()=>applyDevelopmentMigrations(database)) : await verifyCloudStartupSchema(database, await readCloudReleaseMigrations(migrationsRoot));
    if (fresh) {
      await atStage('STORAGE_SEED','STORAGE_SEED_FAILED',observer,()=>applyPortableSeed(database));
      await atStage('STORAGE_CONFIGURATION','STORAGE_CONFIGURATION_FAILED',observer,()=>new DeploymentConfigurationService(database).initializeCurrentDeployment());
      await atStage('STORAGE_BOOKING_BASELINE','STORAGE_BOOKING_BASELINE_FAILED',observer,async()=>{
        const present=(await database.query<{present:boolean}>("SELECT to_regclass('public.student_bookings') IS NOT NULL AS present")).rows[0]?.present;
        if(present)await verifyClassroomBookingBaseline(database);else await initializeFreshClassroomBookingBaseline(database);
      });
    } else await verifyClassroomBookingBaseline(database);
    const verified = await atStage('STORAGE_DATABASE_VERIFY','STORAGE_DATABASE_VERIFY_FAILED',observer,()=>verifyProductionDatabase(database,new LocalPrivateFilesystemAdapter(config.paths.assets)));
    if (marker) {
      license.assertReady();
      const binding = { projectId: marker.projectId, environmentId: marker.environmentId, serviceId: marker.serviceId, volumeId: marker.volumeId };
      await atStage('STORAGE_EXTENSION_LAYOUT','STORAGE_EXTENSION_LAYOUT_FAILED',observer,async()=>{
        await ensureDirectory(join(config.root,'extensions'));await ensureDirectory(join(config.root,'custom'));
        const mapping={format:1,binding,studentExtensions:'extensions',studentCustom:'custom'};
        await writeOrVerifyJson(join(config.root,'student-extension-map.json'),mapping);
        await writeOrVerifyJson(join(config.root,'private-config/student-extension-writers.json'),{format:1,mappingSha256:createHash('sha256').update(JSON.stringify(mapping)).digest('hex'),sourcePolicy:'PRESERVE_NO_OFFICIAL_EXECUTION',participants:[]});
      });
      await atStage('STORAGE_CONTROL_PLANE','STORAGE_CONTROL_PLANE_FAILED',observer,()=>ensureControlPlane(config,binding,license));
      await atStage('STORAGE_READY','STORAGE_READY_COMMIT_FAILED',observer,async()=>{
        const ready={...marker,state:'READY' as const},pending=`${markerPath}.tmp`;await writeOrVerifyJson(pending,ready);await rename(pending,markerPath);
      });
    }
    return { fresh, applied: migrations.applied.length, skipped: migrations.skipped.length, ...verified };
  } finally { await database.close(); }
}
