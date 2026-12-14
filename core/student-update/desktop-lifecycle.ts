import {createHash,createHmac,timingSafeEqual,createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {readFile,writeFile,lstat,readdir,mkdir,rename,open} from 'node:fs/promises';
import {join,resolve,dirname,relative,isAbsolute,sep} from 'node:path';
import {inspectReleaseCore} from './installation-integrity.js';
import {isStudentOwnedPath} from './upgrade-preflight.js';
import {verifyOfficialRelease,lifecycleUpgradePlan,inventoryFingerprint,type OfficialRelease} from './release-lifecycle.js';
import {trustedReleasePublicKey,type ReleaseTrustAnchor} from './release-trust.js';
import {noLinks,disjointSyntheticPaths,writeDurableJson} from './synthetic-scope.js';
import {assertStudentUpdateAdmission} from '../../student-update-guard.mjs';
type Signed={release:OfficialRelease;signature:string};
type FileEntry={path:string;sha256:string;bytes:number};
type Tree={files:FileEntry[];directories:string[]};
const sha=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
const jsonHash=(v:unknown)=>sha(JSON.stringify(v));
async function protectedTreeDigest(root:string){const value=await tree(root);const owned=(p:string)=>p==='config/student-update/fence.json'||p==='config/student-update/.admission.lock'||/^config\/student-update\/\.admission-(?:closed|aborted)-[a-f0-9-]{36}$/.test(p);return jsonHash({files:value.files.filter(f=>!owned(f.path)),directories:value.directories.filter(p=>p!=='config'&&p!=='config/student-update')});}
function relativeSafe(p:string){if(!p||p.includes('\\')||p.includes(':')||p.split('/').some(x=>!x||x==='.'||x==='..'||/[.\s]$/.test(x))||/[\x00-\x1f*?"<>|]/.test(p))throw Error('UPDATE_RELATIVE_PATH_INVALID');}
async function absent(p:string){try{await lstat(p);return false;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return true;throw e;}}
async function tree(root:string):Promise<Tree>{
 await noLinks(root);const files:FileEntry[]=[],directories:string[]=[];let bytes=0;
 async function visit(dir:string,prefix=''){
  for(const name of (await readdir(dir)).sort()){
   const p=prefix?prefix+'/'+name:name;relativeSafe(p);if(name==='.git')throw Error('UPDATE_DEVELOPMENT_WORKTREE_REJECTED');
   const full=join(root,p);await noLinks(full);const s=await lstat(full);
   if(s.isDirectory()){if(directories.length>=30000)throw Error('UPDATE_TREE_LIMIT');directories.push(p);await visit(full,p);}
   else if(s.isFile()){bytes+=s.size;if(bytes>256000000||files.length>=20000||s.size>128*1024**2)throw Error('UPDATE_TREE_LIMIT');files.push({path:p,sha256:sha(await readFile(full)),bytes:s.size});}
   else throw Error('UPDATE_SPECIAL_FILE_REJECTED');
  }
 }await visit(root);return {files,directories};
}
async function clone(from:string,to:string,expected:Tree){
 await noLinks(dirname(to));await mkdir(to,{mode:0o700});
 for(const d of expected.directories)await mkdir(join(to,d),{recursive:true,mode:0o700});
 for(const f of expected.files){await noLinks(join(from,f.path));const bytes=await readFile(join(from,f.path));if(sha(bytes)!==f.sha256)throw Error('UPDATE_SNAPSHOT_CHANGED');await mkdir(dirname(join(to,f.path)),{recursive:true,mode:0o700});await writeFile(join(to,f.path),bytes,{flag:'wx',mode:0o600});}
 if(jsonHash(await tree(to))!==jsonHash(expected))throw Error('UPDATE_CLONE_INTEGRITY_FAILED');
}
const archiveMagic=Buffer.from('NEXREP-STUDENT-UPDATE-1\n');
async function archive(source:string,profile:string,folder:string,key:Buffer,binding:string){
 const installation=await tree(source),identity=await tree(profile),data:Record<string,string>={};
 for(const [tag,root,t] of [['installation',source,installation],['profile',profile,identity]] as const)for(const f of t.files){const bytes=await readFile(join(root,f.path));if(sha(bytes)!==f.sha256)throw Error('UPDATE_SOURCE_CHANGED_DURING_BACKUP');data[tag+'/'+f.path]=bytes.toString('base64');}
 const plaintext=Buffer.from(JSON.stringify({schema:1,binding,installation,identity,data})),nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(archiveMagic);
 const encrypted=Buffer.concat([cipher.update(plaintext),cipher.final()]);plaintext.fill(0);
 const bytes=Buffer.concat([archiveMagic,nonce,cipher.getAuthTag(),encrypted]),file=join(folder,'backup.student-update');await writeFile(file,bytes,{flag:'wx',mode:0o600});
 if(jsonHash(await tree(source))!==jsonHash(installation)||jsonHash(await tree(profile))!==jsonHash(identity))throw Error('UPDATE_SOURCE_CHANGED_DURING_BACKUP');
 return {file,sha256:sha(bytes),installation,identity};
}
async function restore(file:string,expectedSha:string,key:Buffer,binding:string,destination:string){
 await noLinks(file);const bytes=await readFile(file),m=archiveMagic.length;
 if(sha(bytes)!==expectedSha||!bytes.subarray(0,m).equals(archiveMagic))throw Error('UPDATE_BACKUP_INTEGRITY_FAILED');
 const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(m,m+12));decipher.setAAD(archiveMagic);decipher.setAuthTag(bytes.subarray(m+12,m+28));
 let plaintext:Buffer;try{plaintext=Buffer.concat([decipher.update(bytes.subarray(m+28)),decipher.final()]);}catch{throw Error('UPDATE_BACKUP_KEY_OR_TAG_INVALID');}
 let payload;try{payload=JSON.parse(plaintext.toString());}finally{plaintext.fill(0);}
 if(payload.schema!==1||payload.binding!==binding)throw Error('UPDATE_BACKUP_BINDING_MISMATCH');
 await mkdir(destination,{mode:0o700});
 for(const [tag,t] of [['installation',payload.installation],['profile',payload.identity]] as const){
  const root=join(destination,tag);await mkdir(root,{mode:0o700});
  for(const p of t.directories){relativeSafe(p);await mkdir(join(root,p),{recursive:true,mode:0o700});}
  for(const f of t.files){relativeSafe(f.path);const b=Buffer.from(payload.data[tag+'/'+f.path],'base64');if(sha(b)!==f.sha256)throw Error('UPDATE_BACKUP_FILE_CHANGED');await mkdir(dirname(join(root,f.path)),{recursive:true,mode:0o700});await writeFile(join(root,f.path),b,{flag:'wx',mode:0o600});}
  if(jsonHash(await tree(root))!==jsonHash(t))throw Error('UPDATE_RESTORE_INTEGRITY_FAILED');
 }
 return {installation:join(destination,'installation'),profile:join(destination,'profile')};
}
export interface DesktopMaintenancePort {
 /** Must block restart, stop ALL registered writers and physically close storage.
  * A process-list snapshot or a client-supplied boolean is never this receipt. */
 closeAndFence():Promise<{bindingSha256:string}>;
 assertStillClosed(receipt:{bindingSha256:string}):Promise<void>;
 verifyRestored(installation:string,profile:string):Promise<void>;
 /** Human/OS receipt for destination access controls; never silently chmod real data. */
 assertPrivateDestination(path:string):Promise<void>;
 beginFileSwitch?():void;
}
export interface DesktopUpgradeInput {
 source:string;profile:string;workspace:string;installed:Signed;catalog:Signed[];targetId:string;trustAnchor:ReleaseTrustAnchor;
 payload:ReadonlyMap<string,Uint8Array>;backupKey:Buffer;bindingSha256:string;maintenance:DesktopMaintenancePort;
 installedTrustAnchor?:ReleaseTrustAnchor;
 catalogTrustAnchors?:ReadonlyMap<string,ReleaseTrustAnchor>;
 reviewInstallation():Promise<void>;
 /** Optional existing authenticated SQL adapter; no arbitrary downloaded JS. */
 migrateStaged?:(root:string,ids:readonly {id:string;sha256:string}[])=>Promise<void>;
 checkpoint?:(phase:'RETIRED'|'INSTALLED')=>Promise<void>;
 prepareOnly?:boolean;
}
type Journal={schema:1;binding:string;source:string;profile:string;work:string;retired:string;failed:string;profileDigest:string;originalDigest:string;stagedDigest:string;phase:'PREPARED'|'RETIRED'|'INSTALLED'|'COMMITTED'|'ROLLED_BACK'|'RUNNING'|'ROLLBACK_RELEASED';backupSha256:string;releaseId:string;version:number;fromVersion:number};
type Preflight={schema:1;source:string;profile:string;work:string;binding:string;fromVersion:number;sourceDigest:string;profileDigest:string;floorDigest:string|null};
async function floorDigest(source:string){const p=join(source,'config/student-update/trust-floor.json');if(await absent(p))return null;await noLinks(p);return sha(await readFile(p));}
export async function authenticatedDesktopPreflight(work:string,key:Buffer){
 await noLinks(work);const p=join(work,'preflight.json');await noLinks(p);await noLinks(join(work,'preflight-auth.json'));if((await lstat(p)).size>16384||(await lstat(join(work,'preflight-auth.json'))).size>8192)throw Error('UPDATE_PREFLIGHT_LIMIT');const bytes=await readFile(p),a=JSON.parse(await readFile(join(work,'preflight-auth.json'),'utf8')),expected=createHmac('sha256',key).update(bytes).digest();
 if(a.schema!==1||a.sha256!==sha(bytes)||! /^[a-f0-9]{64}$/.test(a.hmac??'')||!timingSafeEqual(expected,Buffer.from(a.hmac,'hex')))throw Error('UPDATE_RECOVERY_AUTHENTICATION_FAILED');return JSON.parse(bytes.toString()) as Preflight;
}
async function journal(work:string,j:Journal,key?:Buffer){await writeDurableJson(join(work,'journal.json'),j);if(key){const bytes=Buffer.from(JSON.stringify(j));await writeDurableJson(join(work,'journal-auth.json'),{schema:1,journalSha256:sha(bytes),hmac:createHmac('sha256',key).update(bytes).digest('hex')});}}
/** Recovery password authenticates an interrupted receipt; no trusted paths or
 * hashes are learned from unauthenticated JSON. Torn receipt updates stop safely. */
export async function authenticatedDesktopJournal(work:string,key:Buffer){
 await noLinks(work);for(const n of ['journal.json','journal-auth.json']){await noLinks(join(work,n));if((await lstat(join(work,n))).size>16384)throw Error('UPDATE_JOURNAL_LIMIT');}
 const bytes=await readFile(join(work,'journal.json')),a=JSON.parse(await readFile(join(work,'journal-auth.json'),'utf8'));
 const expected=createHmac('sha256',key).update(bytes).digest();if(a.schema!==1||a.journalSha256!==sha(bytes)||typeof a.hmac!=='string'||! /^[a-f0-9]{64}$/.test(a.hmac)||!timingSafeEqual(expected,Buffer.from(a.hmac,'hex')))throw Error('UPDATE_RECOVERY_AUTHENTICATION_FAILED');
 return {journal:JSON.parse(bytes.toString()) as Journal,journalSha256:sha(bytes)};
}
function paths(source:string,profile:string,workspace:string){
 if(![source,profile,workspace].every(isAbsolute))throw Error('UPDATE_ABSOLUTE_ROOTS_REQUIRED');
 disjointSyntheticPaths([source,profile,workspace]);
 // Same-volume rename is required; no cross-device copy fallback during switch.
 if(resolve(source).slice(0,3).toLowerCase()!==resolve(workspace).slice(0,3).toLowerCase())throw Error('UPDATE_SAME_VOLUME_REQUIRED');
}
async function assertBinding(value:string){if(!/^[a-f0-9]{64}$/.test(value))throw Error('UPDATE_BINDING_REQUIRED');}
/** General file/backup engine. Existing synthetic entrypoints keep their guards.
 * No default license/profile lookup, DB open, activation, network or subprocess.
 * Production can only be composed with a reviewed maintenance adapter and root. */
export async function executeDesktopUpgrade(i:DesktopUpgradeInput){
 paths(i.source,i.profile,i.workspace);await assertBinding(i.bindingSha256);if(i.backupKey.length!==32)throw Error('UPDATE_BACKUP_KEY_REQUIRED');
 for(const p of [i.source,i.profile,i.workspace])await noLinks(p);if((await lstat(i.source)).dev!==(await lstat(i.workspace)).dev)throw Error('UPDATE_SAME_VOLUME_REQUIRED');await assertStudentUpdateAdmission(i.source);
 if(!await absent(join(i.source,'.git')))throw Error('UPDATE_DEVELOPMENT_WORKTREE_REJECTED');
 const key=trustedReleasePublicKey(i.trustAnchor),installed=verifyOfficialRelease(i.installed.release,i.installed.signature,i.installedTrustAnchor?trustedReleasePublicKey(i.installedTrustAnchor):key),catalog=i.catalog.map(r=>verifyOfficialRelease(r.release,r.signature,i.catalogTrustAnchors?.has(r.release.releaseId)?trustedReleasePublicKey(i.catalogTrustAnchors.get(r.release.releaseId)!):key)),target=catalog.find(r=>r.releaseId===i.targetId);
 if(!target||target.files.some(f=>isStudentOwnedPath(f.path)))throw Error('UPDATE_TARGET_INVALID');
 await i.reviewInstallation();const local=await inspectReleaseCore(i.source,[...new Set([...installed.files,...target.files].map(f=>f.path))]);
 const plan=lifecycleUpgradePlan({installed,target,catalog,local,platform:'desktop',appliedMigrations:installed.migrationDigests??[],targetMigrations:target.migrationDigests??[]});
 if(plan.blockers.some(b=>b!=='MIGRATION_REVIEW_REQUIRED'))throw Error('UPDATE_CORE_CONFLICT');
 if(plan.migrationPlan.length&&!i.migrateStaged)throw Error('UPDATE_SIGNED_MIGRATION_ADAPTER_REQUIRED');
 for(const f of target.files)if(!i.payload.has(f.path)||sha(i.payload.get(f.path)!)!==f.sha256)throw Error('UPDATE_PAYLOAD_MISMATCH');
 const lock=join(i.workspace,'.desktop-update.lock'),handle=await open(lock,'wx',0o600);await handle.writeFile(JSON.stringify({pid:process.pid,binding:i.bindingSha256}));await handle.sync();await handle.close();
 // Lock is intentionally retained as a durable receipt; no automatic lock stealing.
 const work=join(i.workspace,'update-'+randomUUID());await mkdir(work,{mode:0o700});await i.maintenance.assertPrivateDestination(work);
 const receipt=await i.maintenance.closeAndFence();if(receipt.bindingSha256!==i.bindingSha256)throw Error('UPDATE_MAINTENANCE_BINDING_MISMATCH');await i.maintenance.assertStillClosed(receipt);
 const preflight:Preflight={schema:1,source:resolve(i.source),profile:resolve(i.profile),work,binding:i.bindingSha256,fromVersion:installed.version,sourceDigest:await protectedTreeDigest(i.source),profileDigest:jsonHash(await tree(i.profile)),floorDigest:await floorDigest(i.source)};
 await writeDurableJson(join(work,'preflight.json'),preflight);const preflightBytes=Buffer.from(JSON.stringify(preflight));await writeDurableJson(join(work,'preflight-auth.json'),{schema:1,sha256:sha(preflightBytes),hmac:createHmac('sha256',i.backupKey).update(preflightBytes).digest('hex')});
 // A root-level guard survives all later Core writes and is consumed by V8 startup.
 const fence=join(i.source,'config','student-update','fence.json');await mkdir(dirname(fence),{recursive:true});
 const admissionLock=join(dirname(fence),'.admission.lock'),admission=await open(admissionLock,'wx',0o600);await admission.writeFile(JSON.stringify({pid:process.pid,bindingSha256:i.bindingSha256,operationId:work}));await admission.sync();await admission.close();
 if(!await absent(fence)){await noLinks(fence);const old=JSON.parse(await readFile(fence,'utf8'));if(old.schema!==1||old.state!=='RUNNING'||old.bindingSha256!==i.bindingSha256)throw Error('UPDATE_EXISTING_FENCE_REQUIRES_REVIEW');}
 await writeDurableJson(fence,{schema:1,state:'FENCED',bindingSha256:i.bindingSha256,operationId:work});
 await rename(admissionLock,join(dirname(fence),'.admission-closed-'+randomUUID()));
 const saved=await archive(i.source,i.profile,work,i.backupKey,i.bindingSha256),proof=await restore(saved.file,saved.sha256,i.backupKey,i.bindingSha256,join(work,'restore-proof'));
 await i.maintenance.verifyRestored(proof.installation,proof.profile);await i.maintenance.assertStillClosed(receipt);
 // Read/close verification may checkpoint the proof DB. Re-restore a clean stage.
 const stage=await restore(saved.file,saved.sha256,i.backupKey,i.bindingSha256,join(work,'stage'));
 for(const f of target.files){const p=join(stage.installation,f.path);await mkdir(dirname(p),{recursive:true});if(!await absent(p))await noLinks(p);await writeFile(p,i.payload.get(f.path)!,{mode:0o600});}
 if(plan.migrationPlan.length)await i.migrateStaged!(stage.installation,plan.migrationPlan);
 await i.maintenance.verifyRestored(stage.installation,stage.profile);
 if(jsonHash(await tree(stage.profile))!==jsonHash(saved.identity)||jsonHash(await tree(i.profile))!==jsonHash(saved.identity))throw Error('UPDATE_LICENSE_PROFILE_CHANGED');
 // Every non-core/non-DB byte is protected. DB semantics are checked by the port.
 const now=await tree(stage.installation);for(const f of saved.installation.files)if(!target.files.some(t=>t.path===f.path)&&!/^storage\/(?:runtime-db|development-postgres)\//.test(f.path)&&now.files.find(n=>n.path===f.path)?.sha256!==f.sha256)throw Error('UPDATE_STUDENT_FILE_CHANGED');
 const applied=await inspectReleaseCore(stage.installation,target.files.map(f=>f.path));if(inventoryFingerprint(applied)!==inventoryFingerprint(target.files))throw Error('UPDATE_STAGED_CORE_MISMATCH');
 await i.maintenance.assertStillClosed(receipt);if(jsonHash(await tree(i.source))!==jsonHash(saved.installation)||jsonHash(await tree(i.profile))!==jsonHash(saved.identity))throw Error('UPDATE_POST_BACKUP_WRITES');
 const j:Journal={schema:1,binding:i.bindingSha256,source:resolve(i.source),profile:resolve(i.profile),work,retired:join(work,'retired'),failed:join(work,'failed'),profileDigest:jsonHash(saved.identity),originalDigest:jsonHash(saved.installation),stagedDigest:jsonHash(now),phase:'PREPARED',backupSha256:saved.sha256,releaseId:target.releaseId,version:target.version,fromVersion:installed.version};
 await journal(work,j,i.backupKey);
 if(i.prepareOnly)return {status:'PREPARED' as const,work,source:i.source,journalSha256:sha(JSON.stringify(j)),backupFile:saved.file,backupSha256:saved.sha256,licenseActivationCalls:0,releaseId:target.releaseId,fenced:true,automaticRestart:false};
 try{i.maintenance.beginFileSwitch?.();await rename(i.source,j.retired);j.phase='RETIRED';await journal(work,j,i.backupKey);await i.checkpoint?.('RETIRED');await rename(stage.installation,i.source);j.phase='INSTALLED';await journal(work,j,i.backupKey);await i.checkpoint?.('INSTALLED');
  if(jsonHash(await tree(i.source))!==j.stagedDigest||jsonHash(await tree(i.profile))!==j.profileDigest)throw Error('UPDATE_SWITCH_INTEGRITY_FAILED');
  j.phase='COMMITTED';await journal(work,j,i.backupKey);
  return {status:'CANDIDATE_APPLIED' as const,work,source:i.source,journalSha256:sha(JSON.stringify(j)),backupFile:saved.file,backupSha256:saved.sha256,licenseActivationCalls:0,releaseId:target.releaseId,fenced:true,automaticRestart:false};
 }catch{const r=await recoverDesktopUpgrade({workspace:i.workspace,work,expectedSource:i.source,journalSha256:sha(JSON.stringify(j)),profile:i.profile,bindingSha256:i.bindingSha256,maintenance:i.maintenance,receipt,rollbackCommitted:false,backupKey:i.backupKey});return {...r,work};}
}
export async function recoverDesktopUpgrade(i:{workspace:string;work:string;expectedSource:string;journalSha256:string;profile:string;bindingSha256:string;maintenance:DesktopMaintenancePort;receipt:{bindingSha256:string};rollbackCommitted:boolean;backupKey?:Buffer}){
 await assertBinding(i.bindingSha256);const rel=relative(resolve(i.workspace),resolve(i.work));if(!rel||isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep))throw Error('UPDATE_RECOVERY_SCOPE');
 await noLinks(i.work);await noLinks(join(i.work,'journal.json'));const bytes=await readFile(join(i.work,'journal.json'));
 if(sha(bytes)!==i.journalSha256)throw Error('UPDATE_JOURNAL_DIGEST_MISMATCH');const j=JSON.parse(bytes.toString()) as Journal;
 if(j.schema!==1||j.binding!==i.bindingSha256||resolve(j.source)!==resolve(i.expectedSource)||resolve(j.profile)!==resolve(i.profile)||resolve(j.work)!==resolve(i.work)||!['PREPARED','RETIRED','INSTALLED','COMMITTED','ROLLED_BACK'].includes(j.phase))throw Error('UPDATE_JOURNAL_BINDING_MISMATCH');
 if(j.retired!==join(i.work,'retired')||j.failed!==join(i.work,'failed'))throw Error('UPDATE_JOURNAL_PATH_MISMATCH');paths(j.source,j.profile,i.workspace);
 if(i.receipt.bindingSha256!==i.bindingSha256)throw Error('UPDATE_MAINTENANCE_BINDING_MISMATCH');await i.maintenance.assertStillClosed(i.receipt);
 if(jsonHash(await tree(j.profile))!==j.profileDigest)throw Error('UPDATE_LICENSE_PROFILE_CHANGED');
 if(j.phase==='COMMITTED'&&!i.rollbackCommitted)return {status:'CANDIDATE_APPLIED' as const,source:j.source,fenced:true};
 if(j.phase==='ROLLED_BACK')return {status:'ROLLED_BACK' as const,source:j.source,fenced:true};
 if(!await absent(j.retired)){
  if(jsonHash(await tree(j.retired))!==j.originalDigest)throw Error('UPDATE_ORIGINAL_BACKUP_CHANGED');
  if(!await absent(j.source)){if(!await absent(j.failed)||jsonHash(await tree(j.source))!==j.stagedDigest)throw Error('UPDATE_NEW_WRITES_REQUIRE_REVIEW');await rename(j.source,j.failed);}
  await rename(j.retired,j.source);
 }else if(await absent(j.source)||jsonHash(await tree(j.source))!==j.originalDigest)throw Error('UPDATE_RECOVERY_UNPROVEN');
 j.phase='ROLLED_BACK';await journal(i.work,j,i.backupKey);return {status:'ROLLED_BACK' as const,source:j.source,fenced:true};
}

/** Independent worker consumes a previously prepared, hash-bound job. No new
 * backup or implicit retries; a changed source/identity stops before rename. */
export async function commitPreparedDesktopUpgrade(i:{workspace:string;work:string;source:string;profile:string;bindingSha256:string;journalSha256:string;assertClosed():Promise<void>;backupKey?:Buffer}){
 await noLinks(i.work);paths(i.source,i.profile,i.workspace);const rel=relative(resolve(i.workspace),resolve(i.work));if(!rel||isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep))throw Error('UPDATE_PREPARED_SCOPE');
 const bytes=await readFile(join(i.work,'journal.json'));if(sha(bytes)!==i.journalSha256)throw Error('UPDATE_JOURNAL_DIGEST_MISMATCH');const j=JSON.parse(bytes.toString()) as Journal;
 if(j.schema!==1||j.phase!=='PREPARED'||j.binding!==i.bindingSha256||j.source!==resolve(i.source)||j.profile!==resolve(i.profile)||j.work!==resolve(i.work)||j.retired!==join(i.work,'retired')||j.failed!==join(i.work,'failed'))throw Error('UPDATE_PREPARED_BINDING_MISMATCH');
 await i.assertClosed();const stage=join(i.work,'stage','installation');if(jsonHash(await tree(i.source))!==j.originalDigest||jsonHash(await tree(i.profile))!==j.profileDigest||jsonHash(await tree(stage))!==j.stagedDigest)throw Error('UPDATE_PREPARED_SOURCE_CHANGED');
 await rename(i.source,j.retired);j.phase='RETIRED';await journal(i.work,j,i.backupKey);
 await rename(stage,i.source);j.phase='INSTALLED';await journal(i.work,j,i.backupKey);
 if(jsonHash(await tree(i.source))!==j.stagedDigest||jsonHash(await tree(i.profile))!==j.profileDigest)throw Error('UPDATE_SWITCH_INTEGRITY_FAILED');
 j.phase='COMMITTED';await journal(i.work,j,i.backupKey);return {status:'CANDIDATE_APPLIED' as const,work:i.work,journalSha256:sha(JSON.stringify(j)),fenced:true,releaseId:j.releaseId,licenseActivationCalls:0};
}

/** Permit startup only after semantic cold validation and durable trusted floors.
 * Failures retain the fence. Once RUNNING, this physical rollback API refuses. */
export async function finalizeDesktopUpgrade(i:{work:string;source:string;profile:string;bindingSha256:string;journalSha256:string;verifyRestored(root:string,profile:string):Promise<void>;commitTrustedFloor(version:number,releaseId:string):Promise<void>;backupKey?:Buffer}){
 await noLinks(i.work);const file=join(i.work,'journal.json');await noLinks(file);const bytes=await readFile(file);if(sha(bytes)!==i.journalSha256)throw Error('UPDATE_JOURNAL_DIGEST_MISMATCH');const j=JSON.parse(bytes.toString()) as Journal;
 if(j.schema!==1||j.phase!=='COMMITTED'||j.binding!==i.bindingSha256||j.source!==resolve(i.source)||j.profile!==resolve(i.profile)||j.work!==resolve(i.work))throw Error('UPDATE_FINALIZE_BINDING_MISMATCH');
 if(jsonHash(await tree(i.source))!==j.stagedDigest||jsonHash(await tree(i.profile))!==j.profileDigest)throw Error('UPDATE_POST_SWITCH_WRITES');
 await i.verifyRestored(i.source,i.profile);if(jsonHash(await tree(i.profile))!==j.profileDigest)throw Error('UPDATE_LICENSE_PROFILE_CHANGED');
 await i.commitTrustedFloor(j.version,j.releaseId);
 // Journal first: a crash before releasing startup still fails closed; no old
 // committed receipt can be used to roll back a newly advanced version floor.
 j.phase='RUNNING';await journal(i.work,j,i.backupKey);
 await writeDurableJson(join(i.source,'config/student-update/fence.json'),{schema:1,state:'RUNNING',bindingSha256:i.bindingSha256,version:j.version,releaseId:j.releaseId});
 return {status:'READY_TO_START' as const,journalSha256:sha(JSON.stringify(j)),automaticRestart:false,licenseActivationCalls:0};
}

/** Explicit release after authenticated rollback. Full original bytes and the
 * external floor must still match; no DB open or forced overwrite is involved. */
export async function releaseRolledBackDesktopUpgrade(i:{work:string;source:string;profile:string;bindingSha256:string;backupKey:Buffer;assertFloorAllows(version:number):Promise<void>}){
 const auth=await authenticatedDesktopJournal(i.work,i.backupKey),j=auth.journal;
 if(j.schema!==1||j.phase!=='ROLLED_BACK'||j.binding!==i.bindingSha256||j.source!==resolve(i.source)||j.profile!==resolve(i.profile)||j.work!==resolve(i.work)||!Number.isSafeInteger(j.fromVersion))throw Error('UPDATE_ROLLBACK_RELEASE_BINDING');
 if(jsonHash(await tree(i.source))!==j.originalDigest||jsonHash(await tree(i.profile))!==j.profileDigest)throw Error('UPDATE_ROLLBACK_POST_WRITES');
 await i.assertFloorAllows(j.fromVersion);j.phase='ROLLBACK_RELEASED';await journal(i.work,j,i.backupKey);
 await writeDurableJson(join(i.source,'config/student-update/fence.json'),{schema:1,state:'RUNNING',bindingSha256:i.bindingSha256,version:j.fromVersion});return {status:'ROLLED_BACK_READY_TO_START' as const,version:j.fromVersion,automaticRestart:false,licenseActivationCalls:0};
}

/** Backup/preparation failed before any Core switch. Authenticate the prior
 * snapshot, verify every non-updater byte/profile/floor and only release this
 * job's own fence. A partial journal or any new data requires manual review. */
export async function abortUnchangedDesktopUpgrade(i:{work:string;source:string;profile:string;bindingSha256:string;backupKey:Buffer;assertClosed():Promise<void>;assertFloorAllows(version:number):Promise<void>}){
 if(!await absent(join(i.work,'journal.json')))throw Error('UPDATE_USE_JOURNAL_RECOVERY');const p=await authenticatedDesktopPreflight(i.work,i.backupKey);
 if(p.schema!==1||p.work!==resolve(i.work)||p.source!==resolve(i.source)||p.profile!==resolve(i.profile)||p.binding!==i.bindingSha256||!Number.isSafeInteger(p.fromVersion))throw Error('UPDATE_PREFLIGHT_BINDING_MISMATCH');
 await i.assertClosed();if(await protectedTreeDigest(i.source)!==p.sourceDigest||jsonHash(await tree(i.profile))!==p.profileDigest||await floorDigest(i.source)!==p.floorDigest)throw Error('UPDATE_PREFLIGHT_SOURCE_CHANGED');
 await i.assertFloorAllows(p.fromVersion);const directory=join(i.source,'config/student-update'),lock=join(directory,'.admission.lock'),fence=join(directory,'fence.json');
 if(!await absent(lock)){await noLinks(lock);const owner=JSON.parse(await readFile(lock,'utf8'));if(owner.operationId!==i.work||owner.bindingSha256!==i.bindingSha256)throw Error('UPDATE_FOREIGN_ADMISSION_LOCK');await rename(lock,join(directory,'.admission-aborted-'+randomUUID()));}
 if(!await absent(fence)){await noLinks(fence);const owner=JSON.parse(await readFile(fence,'utf8'));if(owner.state!=='FENCED'||owner.operationId!==i.work||owner.bindingSha256!==i.bindingSha256)throw Error('UPDATE_FOREIGN_FENCE');}
 await writeDurableJson(fence,{schema:1,state:'RUNNING',bindingSha256:i.bindingSha256,version:p.fromVersion});return {status:'ABORTED_UNCHANGED_READY_TO_START' as const,version:p.fromVersion,coreWrites:0,licenseActivationCalls:0};
}
