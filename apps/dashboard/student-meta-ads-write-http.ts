import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {chmod,lstat,mkdir,open,readFile,realpath} from 'node:fs/promises';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {join} from 'node:path';

import type {ApplicationDatabase} from '../../database/database.js';
import {OwnerMetaAdsControlledWriteManager} from '../../integrations/meta-ads/owner-controlled-write.js';
import type {OwnerMetaAdsReadManager} from '../../integrations/meta-ads/owner-meta-ads-manager.js';
import {currentStudentMetaAdsBinding,StudentCompanyPartitionVault,StudentMetaAdsControlledWriteVault,
  type StudentMetaAdsBinding} from '../../integrations/meta-ads/student-controlled-write-vault.js';
import {U4bApprovedPlanResolver} from '../../integrations/meta-ads/u4b-approved-plan.js';
import {initializeU4bIsolated,U4bMvpManager} from '../../integrations/meta-ads/u4b-mvp.js';
import {composeU4bControlledWrite} from '../../integrations/meta-ads/u4b-write-composition.js';
import {OwnerVaultMetaAssetVerifier} from '../../integrations/meta-ads/u4b-meta-asset-verifier.js';
import {canonicalJson} from '../../integrations/meta-ads/write-execution/contracts.js';
import {metaAdsAccountSettingsHttp} from './meta-ads-account-settings-http.js';
import {ownerMetaAdsWriteHttp} from './owner-meta-ads-write-http.js';

type StudentMetaAdsWriteInput={database:ApplicationDatabase;root:string;publicOrigin:string;
  environment?:Readonly<Record<string,string|undefined>>;ownerActor:string;fetchImpl?:typeof fetch;
  encryptedReadManager?:()=>Promise<OwnerMetaAdsReadManager>;
  runOperation?:<T>(work:()=>Promise<T>)=>Promise<T>};

export type StudentMetaAdsWriteRuntime={
  readonly key:string;
  readonly binding:StudentMetaAdsBinding;
  readonly root:string;
  readonly controlled:OwnerMetaAdsControlledWriteManager;
  readonly u4b:U4bMvpManager;
  readonly settingsHttp:ReturnType<typeof metaAdsAccountSettingsHttp>;
  readonly writeHttp:ReturnType<typeof ownerMetaAdsWriteHttp>;
};

function bindingRecord(binding:StudentMetaAdsBinding){return {version:1 as const,workspaceId:binding.workspaceId,
  companyId:binding.companyId,activeVersionId:binding.activeVersionId};}
function bindingKey(binding:StudentMetaAdsBinding){return createHash('sha256').update(canonicalJson(bindingRecord(binding))).digest('hex');}

async function requireDirectory(path:string){
  await mkdir(path,{recursive:true,mode:0o700});
  const value=await lstat(path);
  if(!value.isDirectory()||value.isSymbolicLink()||await realpath(path)!==path)throw new Error('STUDENT_META_WRITE_BINDING_DIRECTORY_INVALID');
  await chmod(path,0o700);
}

/** v2.3.3 M1: one write partition per Workspace+Company. `companies/<sha(ws,co)>.json` (new, immutable) names the
 * Brain version the partition was opened under ("anchor"); the partition itself stays `bindings/<sha(ws,co,anchor)>`
 * with its unchanged `binding.json`. Inheritance for installed Students: the first time a Company is opened after
 * this change, the partition of its CURRENT Brain version is adopted (settings, budget, Enable, drafts, queue kept);
 * partitions of its earlier Brain versions are left as they are and never read. A different Company always gets its
 * own pointer and partition, so nothing crosses Companies. Owner decision 2026-11-07: within the same Company,
 * proposals, drafts, approvals, write settings, budget and Enable stay valid across Brain versions with no
 * reconfirmation. */
function companyRecord(binding:StudentMetaAdsBinding){return {version:1 as const,workspaceId:binding.workspaceId,companyId:binding.companyId};}
function companyKey(binding:StudentMetaAdsBinding){return createHash('sha256').update(canonicalJson(companyRecord(binding))).digest('hex');}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const NO_FOLLOW=typeof constants.O_NOFOLLOW==='number'?constants.O_NOFOLLOW:0;
const pointerInvalid=()=>new Error('STUDENT_META_WRITE_COMPANY_POINTER_INVALID');

/** Reads the Company pointer through one no-follow handle: lstat first, then the same file through fstat of the open
 * handle (regular file, one link, same inode), then its content. Only a pointer that passed every check gets
 * chmod 0600, through that same handle and never by path, so a swapped or linked pointer is never touched. */
async function readCompanyPointer(root:string,binding:StudentMetaAdsBinding):Promise<StudentMetaAdsBinding|null>{
  const path=join(root,'companies',`${companyKey(binding)}.json`);
  const before=await lstat(path).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error;});
  if(!before)return null;
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw pointerInvalid();
  let handle;
  try{handle=await open(path,constants.O_RDWR|NO_FOLLOW);}catch{throw pointerInvalid();}
  try{
    const state=await handle.stat();
    if(!state.isFile()||state.nlink!==1||state.ino!==before.ino||state.dev!==before.dev)throw pointerInvalid();
    let value:Record<string,unknown>;
    try{value=JSON.parse(await handle.readFile('utf8')) as Record<string,unknown>;}catch{throw pointerInvalid();}
    const anchor=String(value.anchorVersionId??'');
    if(Object.keys(value).sort().join(',')!=='anchorVersionId,companyId,version,workspaceId'||value.version!==1
      ||value.workspaceId!==binding.workspaceId||value.companyId!==binding.companyId||!UUID.test(anchor))throw pointerInvalid();
    await handle.chmod(0o600);
    return {workspaceId:binding.workspaceId,companyId:binding.companyId,activeVersionId:anchor};
  }finally{await handle.close();}
}

/** The partition binding of the current Company, creating the pointer once (anchor = current Brain version). */
async function companyPartitionBinding(root:string,current:StudentMetaAdsBinding):Promise<StudentMetaAdsBinding>{
  const existing=await readCompanyPointer(root,current);if(existing)return existing;
  const directory=join(root,'companies');await requireDirectory(directory);
  const path=join(directory,`${companyKey(current)}.json`);
  let handle;
  // Exclusive create never follows a link. A pointer that already exists (EEXIST) is only read and checked below.
  try{handle=await open(path,'wx',0o600);
    await handle.writeFile(`${canonicalJson({...companyRecord(current),anchorVersionId:current.activeVersionId})}\n`,'utf8');
    await handle.chmod(0o600);await handle.sync();}
  catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  finally{await handle?.close();}
  const pointer=await readCompanyPointer(root,current);if(!pointer)throw pointerInvalid();
  return pointer;
}

/** The immutable private partition of one partition binding (format unchanged since v2.3.2). */
async function boundRoot(root:string,binding:StudentMetaAdsBinding){
  const key=bindingKey(binding),partition=join(root,'bindings',key);await requireDirectory(partition);
  const recordPath=join(partition,'binding.json'),expected=`${canonicalJson(bindingRecord(binding))}\n`;
  let handle;
  try{handle=await open(recordPath,'wx',0o600);await handle.writeFile(expected,'utf8');await handle.sync();}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    const state=await lstat(recordPath);
    if(!state.isFile()||state.isSymbolicLink()||state.nlink!==1||await readFile(recordPath,'utf8')!==expected){
      throw new Error('STUDENT_META_WRITE_BINDING_RECORD_INVALID');
    }
  }finally{await handle?.close();}
  await chmod(recordPath,0o600);return {key,partition};
}

function sameBinding(left:StudentMetaAdsBinding,right:StudentMetaAdsBinding){
  return left.workspaceId===right.workspaceId&&left.companyId===right.companyId&&left.activeVersionId===right.activeVersionId;
}

/** Process-lifetime registry. The promise itself is cached so concurrent first
 * requests cannot create different managers for the same binding. This keeps
 * Emergency OFF, control execution and settings admission queues shared across
 * every Student HTTP request, matching the Owner runtime semantics. */
export class StudentMetaAdsWriteRuntimeRegistry{
  readonly #runtimes=new Map<string,Promise<StudentMetaAdsWriteRuntime>>();
  constructor(readonly input:StudentMetaAdsWriteInput){}

  /** The runtime of the current Workspace+Company (v2.3.3 M1). The same Company keeps one runtime across Brain
   * versions, so Emergency OFF, settings and queues stay shared; another Company gets its own runtime. */
  async runtimeForCurrentBinding():Promise<StudentMetaAdsWriteRuntime|null>{
    const binding=await currentStudentMetaAdsBinding(this.input.database);if(!binding)return null;
    const key=companyKey(binding);let pending=this.#runtimes.get(key);
    if(!pending){
      pending=this.#build(binding);this.#runtimes.set(key,pending);
      pending.catch(()=>{if(this.#runtimes.get(key)===pending)this.#runtimes.delete(key);});
    }
    return pending;
  }

  /** Ads Center status. CONFIGURED only when this binding's controlled write can write now
   * (CONTROLLED_WRITE mode, Emergency OFF not pressed, current ads_management evidence).
   * It never creates a partition: a binding that never opened the write page is NOT_CONFIGURED,
   * and any error is NOT_CONFIGURED. */
  async controlledWriteState():Promise<'CONFIGURED'|'NOT_CONFIGURED'>{
    const read=async()=>{
      const binding=await currentStudentMetaAdsBinding(this.input.database);if(!binding)return false;
      const partition=await readCompanyPointer(this.input.root,binding);if(!partition)return false;
      const record=await lstat(join(this.input.root,'bindings',bindingKey(partition),'binding.json')).catch(()=>null);
      if(!record||!record.isFile()||record.isSymbolicLink())return false;
      const runtime=await this.runtimeForCurrentBinding();
      return Boolean(runtime&&runtime.key===companyKey(binding)&&(await runtime.controlled.status()).writeCapability===true);
    };
    try{return (this.input.runOperation?await this.input.runOperation(read):await read())?'CONFIGURED':'NOT_CONFIGURED';}
    catch{return 'NOT_CONFIGURED';}
  }

  async #build(current:StudentMetaAdsBinding):Promise<StudentMetaAdsWriteRuntime>{
    const binding=await companyPartitionBinding(this.input.root,current);
    const {partition}=await boundRoot(this.input.root,binding),key=companyKey(binding);
    const vaultFor=async(now:StudentMetaAdsBinding)=>{
      const encrypted=this.input.encryptedReadManager?await this.input.encryptedReadManager():undefined;
      const real=encrypted?.vault??new StudentMetaAdsControlledWriteVault(this.input.database,now,this.input.environment??process.env);
      if(!sameBinding(real.binding,now))throw new Error('STUDENT_META_WRITE_VAULT_BINDING_MISMATCH');
      return real;
    };
    // Fail early, as before, when the current Vault does not belong to the current binding.
    await vaultFor(current);
    const vault=new StudentCompanyPartitionVault(this.input.database,binding,vaultFor);
    // Approved plans of every Brain version of this Workspace+Company (Owner decision 2026-11-07).
    const plans=new U4bApprovedPlanResolver(this.input.database,vault,{companyPartition:true});
    const controlled=new OwnerMetaAdsControlledWriteManager(this.input.database,vault,partition,'U4B_ONLY',()=>new Date(),
      this.input.fetchImpl??globalThis.fetch);
    await controlled.initialize();
    const u4bResult=await initializeU4bIsolated(new U4bMvpManager(controlled.root,
      new OwnerVaultMetaAssetVerifier(vault,()=>new Date(),this.input.fetchImpl??globalThis.fetch)));
    if(!u4bResult.manager)throw new Error(u4bResult.diagnostic?.code??'U4B_NOT_COMPOSED');
    // U4b-FIX2 + U4B_ONLY: one composition wires exact admission at stage, approval and final POST.
    const u4b=u4bResult.manager;composeU4bControlledWrite(controlled,u4b,plans);
    return {key,binding,root:partition,controlled,u4b,
      settingsHttp:metaAdsAccountSettingsHttp({manager:u4b,controlled,publicOrigin:this.input.publicOrigin,
        ownerActor:this.input.ownerActor,plans}),
      writeHttp:ownerMetaAdsWriteHttp({manager:controlled,publicOrigin:this.input.publicOrigin,
        ownerActor:this.input.ownerActor,allowLegacyStage:false,requireU4bProposal:true})};
  }
}

function unavailable(response:ServerResponse,code='STUDENT_META_WRITE_CONTROL_UNAVAILABLE'){
  response.writeHead(409,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','x-frame-options':'DENY'});
  response.end(`<!doctype html><meta charset="utf-8"><title>Controlled Meta Ads write unavailable</title><p>An ACTIVE Company Brain and the workspace Meta READ connection are required. Controlled write remains OFF.</p><p><strong>${code.replace(/[^A-Z0-9_]/g,'')}</strong></p>`);
}

export function studentMetaAdsWriteHttp(input:StudentMetaAdsWriteInput&{runtimeRegistry?:StudentMetaAdsWriteRuntimeRegistry}){
  const registry=input.runtimeRegistry??new StudentMetaAdsWriteRuntimeRegistry(input);
  return async(request:IncomingMessage,response:ServerResponse,url:URL):Promise<boolean>=>{
    if(url.pathname!=='/owner/meta-ads-write'&&url.pathname!=='/owner/meta-ads-settings')return false;
    const execute=async()=>{
      try{
        const runtime=await registry.runtimeForCurrentBinding();if(!runtime){unavailable(response);return true;}
        return url.pathname==='/owner/meta-ads-settings'
          ?runtime.settingsHttp(request,response,url):runtime.writeHttp(request,response,url);
      }catch(error){
        const code=error instanceof Error&&/^[A-Z0-9_]{3,100}$/.test(error.message)
          ?error.message:'STUDENT_META_WRITE_CONTROL_UNAVAILABLE';
        unavailable(response,code);return true;
      }
    };
    return input.runOperation?input.runOperation(execute):execute();
  };
}
