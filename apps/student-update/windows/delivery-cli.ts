import {readFile,lstat,mkdir,readdir} from 'node:fs/promises';import {join,dirname,resolve,isAbsolute} from 'node:path';import {fileURLToPath} from 'node:url';import {createHash,scryptSync,randomBytes} from 'node:crypto';import {createInterface} from 'node:readline/promises';import {Writable} from 'node:stream';import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {z} from 'zod';
import {runWindowsProductUpgrade,verifyUpdaterControl,readPublicPackage} from './product-delivery.js';import {createDesktopMaintenance,type DesktopClosedTool} from './desktop-maintenance.js';import {ReleaseTrustAnchorSchema,type ReleaseTrustAnchor} from '../../../core/student-update/release-trust.js';import {writeDurableJson,noLinks} from '../../../core/student-update/synthetic-scope.js';import {discoverV7Installations} from './installation-probe.mjs';
import {authenticatedDesktopJournal,authenticatedDesktopPreflight,abortUnchangedDesktopUpgrade,recoverDesktopUpgrade,releaseRolledBackDesktopUpgrade} from '../../../core/student-update/desktop-lifecycle.js';
import {inspectUpgradeLocation} from './installation-location.mjs';
import {assertSyntheticIdentityScope,ownedPath} from '../../../core/student-update/synthetic-scope.js';
import {verifyOfficialRelease,inventoryFingerprint} from '../../../core/student-update/release-lifecycle.js';import {trustedReleasePublicKey} from '../../../core/student-update/release-trust.js';import {inspectReleaseCore} from '../../../core/student-update/installation-integrity.js';
// Build-time PUBLIC root only. Default candidate cannot operate on real data.
declare const __NEXREP_PUBLIC_UPDATE_ROOT__:ReleaseTrustAnchor|null;
const embeddedRoot=typeof __NEXREP_PUBLIC_UPDATE_ROOT__==='undefined'?null:__NEXREP_PUBLIC_UPDATE_ROOT__;
const exec=promisify(execFile),hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const controlSchema=z.object({schema:z.literal(1),installedRoot:ReleaseTrustAnchorSchema,policyFloor:z.number().int().positive(),versionFloor:z.number().int().positive(),databaseRelativePath:z.string().regex(/^storage\/[A-Za-z0-9_-]+$/),closedTool:z.object({relativePath:z.string().regex(/^[A-Za-z0-9_/-]+\.exe$/),sha256:z.string().regex(/^[a-f0-9]{64}$/),version:z.string(),compatibilityEvidenceSha256:z.string().regex(/^[a-f0-9]{64}$/),supportFiles:z.array(z.object({name:z.string().regex(/^[A-Za-z0-9_.-]+$/),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).max(127).optional()}).strict()}).strict();
export async function standaloneUpdater(args:string[],base=dirname(fileURLToPath(import.meta.url))){
 if(args[0]==='--about'&&args.length===1)return {tool:'NEXREP_WINDOWS_LIFECYCLE_UPDATER',trustRootProvisioned:embeddedRoot!==null,mode:embeddedRoot?.keyId.startsWith('synthetic-')?'SYNTHETIC_ONLY':'CANDIDATE_NOT_RELEASED',automaticDownload:false,automaticActivation:false,requiresVerifiedBackup:true,requiresClosedWriters:true};
 if(process.platform!=='win32'||Number(process.versions.node.split('.')[0])!==24||Number(process.versions.node.split('.')[1])<11)throw Error('UPDATER_NODE24_WINDOWS_REQUIRED');
 if(!embeddedRoot)throw Error('OFFICIAL_UPDATE_ROOT_NOT_PROVISIONED_NO_INSTALLATION_READ');
 let synthetic:Awaited<ReturnType<typeof assertSyntheticIdentityScope>>|undefined;
 if(embeddedRoot.keyId.startsWith('synthetic-')){const workspace=process.env.NEXREP_SYNTHETIC_WORKSPACE,profile=process.env.STUDENT_LICENSE_PROFILE;if(!workspace||!isAbsolute(workspace)||!profile)throw Error('SYNTHETIC_WORKSPACE_REQUIRED_NO_DEFAULT_IDENTITY');synthetic=await assertSyntheticIdentityScope(workspace,profile);}
 const recovering=args.length<=2&&args[0]==='--recover';
 if(!recovering&&(args.length>1||args.some(a=>a.startsWith('--'))))throw Error('UPDATER_EXPLICIT_FOLDER_ONLY');
 const packageRoot=join(base,'release');await noLinks(packageRoot);const controlFile=join(packageRoot,'updater-control.json');await noLinks(controlFile);const stat=await lstat(controlFile);if(stat.size>65536)throw Error('UPDATER_CONTROL_LIMIT');
 const signed=JSON.parse(await readFile(controlFile,'utf8'));const control=controlSchema.parse(verifyUpdaterControl(signed.value,signed.signature,embeddedRoot));
 // Package authority is checked by runWindowsProductUpgrade before any original
 // data is read. This initial read extracts only public release metadata.
 const offer=await readPublicPackage(packageRoot);verifyOfficialRelease(offer.installed.release,offer.installed.signature,trustedReleasePublicKey(control.installedRoot));
 if(recovering){let work=args[1];if(!work){const terminal=createInterface({input:process.stdin,output:process.stdout});try{work=await terminal.question('Interrupted update folder / 中断升级的工作目录: ');}finally{terminal.close();}}if(!work||!isAbsolute(work))throw Error('UPDATER_RECOVERY_ABSOLUTE_FOLDER_REQUIRED');if(synthetic)ownedPath(synthetic.workspace,work);return recoverStandalone(resolve(work),packageRoot,control,synthetic);}
 const locate=async(candidates:string[])=>{if(offer.installed.release.version===7)return discoverV7Installations(candidates);const installations=[];for(const root of candidates){try{const files=await inspectReleaseCore(root,offer.installed.release.files.map(f=>f.path));if(inventoryFingerprint(files)===offer.installed.release.fingerprint)installations.push({root,status:'IDENTIFIED_READ_ONLY'});}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}return {status:installations.length===1?'SINGLE_INSTALLATION':'REVIEW_REQUIRED',installations};};
 let discovery=await locate(args.length?[resolve(args[0]!)]:[join(base,'..','Student-AI-Business-System'),join(base,'..','AI-Business-System'),join(base,'..','student-clean-export-v7-verified')]);
 if(!args.length&&discovery.status!=='SINGLE_INSTALLATION'){const terminal=createInterface({input:process.stdin,output:process.stdout});try{const folder=(await terminal.question('Drag the existing Student installation folder here / 请将原学员安装目录拖入此窗口: ')).trim().replace(/^"(.*)"$/,'$1');if(!isAbsolute(folder))throw Error('UPDATER_INSTALLATION_FOLDER_REQUIRED');discovery=await locate([folder]);}finally{terminal.close();}}
 if(discovery.status!=='SINGLE_INSTALLATION'||discovery.installations[0]?.status!=='IDENTIFIED_READ_ONLY')throw Error('UPDATER_INSTALLATION_SELECTION_OR_CONFLICT_REVIEW_REQUIRED');const source=discovery.installations[0].root;
 if(synthetic)ownedPath(synthetic.workspace,source);
 const location=await inspectUpgradeLocation({source,databaseRelativePath:control.databaseRelativePath,oneDriveRoots:synthetic?[]:[...new Set([process.env.OneDrive,process.env.OneDriveConsumer,process.env.OneDriveCommercial].filter((p):p is string=>Boolean(p)))],environment:synthetic?{}:process.env});
 process.stdout.write(JSON.stringify({phase:'LOCATION_REVIEW',...location,closeAllInstancesBeforeUpgrade:true})+'\n');
 // Never import/execute code from the installed V7 to locate its private profile.
 if(!synthetic&&(!process.env.LOCALAPPDATA||process.env.STUDENT_LICENSE_PROFILE))throw Error('UPDATER_EXPLICIT_NONDEFAULT_PROFILE_REVIEW_REQUIRED');
 const profile=synthetic?.profile??join(process.env.LOCALAPPDATA!,'AI-Business-System-License');
 let muted=false;const output=new Writable({write(chunk,_encoding,next){if(!muted)process.stdout.write(chunk);next();}});const terminal=createInterface({input:process.stdin,output,terminal:process.stdin.isTTY});
 let secret='';try{
  const confirm=await terminal.question('Close your Business System first. Upgrade this installation? Type YES / 请先关闭系统，输入YES确认升级: ');if(confirm!=='YES')throw Error('UPDATER_CANCELLED');
  process.stdout.write('Recovery password (12+ characters, keep it privately) / 恢复口令（至少12字符，请私下保存）: ');muted=true;secret=await terminal.question('');muted=false;process.stdout.write('\n');if(secret.length<12)throw Error('UPDATER_RECOVERY_PASSWORD_TOO_SHORT');
 }finally{muted=false;terminal.close();}
 const workspace=join(dirname(source),'.nexrep-update-'+randomBytes(12).toString('hex'));await mkdir(workspace,{mode:0o700});
 const salt=randomBytes(16);const backupKey=scryptSync(secret,salt,32);secret='';const binding=hash(JSON.stringify({source:resolve(source),profile:resolve(profile)}));await writeDurableJson(join(workspace,'recovery-salt.json'),{schema:1,salt:salt.toString('base64'),bindingSha256:binding});
 process.stdout.write(JSON.stringify({phase:'PREPARING',recoveryWorkspace:workspace,keepRecoveryPassword:true})+'\n');
 const tool:DesktopClosedTool={path:join(packageRoot,control.closedTool.relativePath),...control.closedTool};
 const assertAllWritersStopped=async()=>{
  // Conservative legacy fallback: no untracked node runtime is accepted. Never
  // kill it; ask the student to close it, preserving all unrelated work.
  const env={SystemRoot:process.env.SystemRoot!,NEXREP_UPDATER_PID:String(process.pid)};
  const script="$ErrorActionPreference='Stop';$self=[int]$env:NEXREP_UPDATER_PID;$p=@(Get-CimInstance Win32_Process|Where-Object {$_.Name -match '^node(?:[.]exe)?$' -and $_.ProcessId -ne $self});if($p.Count -gt 0){exit 3};'CLEAR'";
  try{const r=await exec(join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{env,windowsHide:true,timeout:15000,maxBuffer:1024});if(r.stdout.trim()!=='CLEAR')throw Error();}catch{throw Error('UPDATER_OTHER_RUNTIME_ACTIVE_OR_UNKNOWN');}
 };
 const assertPrivateDestination=async(p:string)=>{
  await noLinks(p);const env={SystemRoot:process.env.SystemRoot!,NEXREP_UPDATER_ACL:p};
  const script="$ErrorActionPreference='Stop';$a=Get-Acl -LiteralPath $env:NEXREP_UPDATER_ACL;$bad=@($a.Access|Where-Object {$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -in @('S-1-1-0','S-1-5-11','S-1-5-32-545')});if($bad.Count -gt 0){exit 4};'PRIVATE'";
  try{const r=await exec(join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{env,windowsHide:true,timeout:15000,maxBuffer:1024});if(r.stdout.trim()!=='PRIVATE')throw Error();}catch{throw Error('UPDATER_BACKUP_ACL_REQUIRES_REVIEW');}
 };
 const maintenance=createDesktopMaintenance({source,profile,databaseRelativePath:control.databaseRelativePath,bindingSha256:binding,tool,expectedMigrations:offer.installed.release.migrationDigests??[],targetMigrations:offer.catalog.find(r=>r.release.releaseId===offer.targetId)!.release.migrationDigests??[],assertAllWritersStopped,assertPrivateDestination});
 const floorFile=join(source,'config/student-update/trust-floor.json');let policyFloor=control.policyFloor,versionFloor=control.versionFloor;
 try{await noLinks(floorFile);const old=JSON.parse(await readFile(floorFile,'utf8'));if(old.bindingSha256!==binding||!Number.isInteger(old.policyFloor)||!Number.isInteger(old.versionFloor))throw Error('UPDATER_FOREIGN_TRUST_FLOOR');policyFloor=Math.max(policyFloor,old.policyFloor);versionFloor=Math.max(versionFloor,old.versionFloor);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 try{return await runWindowsProductUpgrade({source,profile,workspace,packageRoot,databaseRelativePath:control.databaseRelativePath,root:embeddedRoot,installedRoot:control.installedRoot,trustedPolicyFloor:policyFloor,trustedVersionFloor:versionFloor,now:new Date().toISOString(),reviewedExtensions:[],backupKey,bindingSha256:binding,maintenance,commitTrustedFloor:async(v,_id,p)=>{await writeDurableJson(floorFile,{schema:1,bindingSha256:binding,policyFloor:Math.max(policyFloor,p),versionFloor:Math.max(versionFloor,v)});}});}
 finally{backupKey.fill(0);}
}
async function recoverStandalone(work:string,packageRoot:string,control:z.infer<typeof controlSchema>,synthetic?:{workspace:string;profile:string}){
 await noLinks(work);try{await lstat(join(work,'journal.json'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;let preflight=false;try{await lstat(join(work,'preflight.json'));preflight=true;}catch(m){if((m as NodeJS.ErrnoException).code!=='ENOENT')throw m;}if(!preflight){const jobs=(await readdir(work)).filter(n=>/^update-[a-f0-9-]{36}$/.test(n));if(jobs.length!==1)throw Error('UPDATER_RECOVERY_JOB_SELECTION_REQUIRED');work=join(work,jobs[0]!);await noLinks(work);}}
 const workspace=dirname(work),saltPath=join(workspace,'recovery-salt.json');await noLinks(saltPath);if((await lstat(saltPath)).size>8192)throw Error('UPDATER_RECOVERY_SALT_INVALID');const saved=JSON.parse(await readFile(saltPath,'utf8'));
 if(saved.schema!==1||typeof saved.salt!=='string'||Buffer.from(saved.salt,'base64').length!==16)throw Error('UPDATER_RECOVERY_SALT_INVALID');
 let muted=false;const output=new Writable({write(b,_e,next){if(!muted)process.stdout.write(b);next();}}),terminal=createInterface({input:process.stdin,output,terminal:process.stdin.isTTY});let secret='';
 try{if(await terminal.question('Recover this interrupted update? Type YES / 输入YES恢复本次中断的升级: ')!=='YES')throw Error('UPDATER_CANCELLED');process.stdout.write('Recovery password / 恢复口令: ');muted=true;secret=await terminal.question('');}finally{muted=false;terminal.close();process.stdout.write('\n');}
 const key=scryptSync(secret,Buffer.from(saved.salt,'base64'),32);secret='';
 try{
  let beforeSwitch=false;try{await lstat(join(work,'journal.json'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')beforeSwitch=true;else throw e;}
  const auth=beforeSwitch?{journal:await authenticatedDesktopPreflight(work,key),journalSha256:''}:await authenticatedDesktopJournal(work,key),j=auth.journal;const expectedProfile=synthetic?.profile??(process.env.LOCALAPPDATA?join(process.env.LOCALAPPDATA,'AI-Business-System-License'):null);if(!expectedProfile||resolve(j.profile)!==resolve(expectedProfile)||j.binding!==saved.bindingSha256||j.binding!==hash(JSON.stringify({source:resolve(j.source),profile:resolve(j.profile)})))throw Error('UPDATER_RECOVERY_IDENTITY_BINDING');if(synthetic)ownedPath(synthetic.workspace,j.source);
  let closedRoot=j.source;if('retired' in j)try{await lstat(j.retired);closedRoot=j.retired;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  const original=await readPublicPackage(packageRoot);
  const maintenance=createDesktopMaintenance({source:closedRoot,profile:j.profile,databaseRelativePath:control.databaseRelativePath,bindingSha256:j.binding,expectedMigrations:original.installed.release.migrationDigests??[],tool:{path:join(packageRoot,control.closedTool.relativePath),...control.closedTool},assertAllWritersStopped:async()=>{
   const script="$ErrorActionPreference='Stop';$self=[int]$env:NEXREP_UPDATER_PID;if(@(Get-CimInstance Win32_Process|Where-Object {$_.Name -match '^node(?:[.]exe)?$' -and $_.ProcessId -ne $self}).Count){exit 3};'CLEAR'";
   try{const r=await exec(join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{env:{SystemRoot:process.env.SystemRoot!,NEXREP_UPDATER_PID:String(process.pid)},windowsHide:true,timeout:15000,maxBuffer:1024});if(r.stdout.trim()!=='CLEAR')throw Error();}catch{throw Error('UPDATER_OTHER_RUNTIME_ACTIVE_OR_UNKNOWN');}
  },assertPrivateDestination:async()=>{throw Error('RECOVERY_MUST_NOT_CREATE_NEW_BACKUP');}});
  const receipt=await maintenance.closeAndFence();if(beforeSwitch)return await abortUnchangedDesktopUpgrade({work,source:j.source,profile:j.profile,bindingSha256:j.binding,backupKey:key,assertClosed:()=>maintenance.assertStillClosed(receipt),assertFloorAllows:async v=>{if(v<control.versionFloor)throw Error('UPDATE_ROLLBACK_FLOOR_FORBIDDEN');}});
  const recovered=await recoverDesktopUpgrade({workspace,work,expectedSource:j.source,journalSha256:auth.journalSha256,profile:j.profile,bindingSha256:j.binding,maintenance,receipt,rollbackCommitted:true,backupKey:key});
  if(recovered.status!=='ROLLED_BACK')return recovered;
  return await releaseRolledBackDesktopUpgrade({work,source:j.source,profile:j.profile,bindingSha256:j.binding,backupKey:key,assertFloorAllows:async version=>{if(version<control.versionFloor)throw Error('UPDATE_ROLLBACK_FLOOR_FORBIDDEN');const p=join(j.source,'config/student-update/trust-floor.json');try{await noLinks(p);const floor=JSON.parse(await readFile(p,'utf8'));if(floor.bindingSha256!==j.binding||floor.versionFloor>version)throw Error('UPDATE_ROLLBACK_FLOOR_FORBIDDEN');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}});
 }finally{key.fill(0);}
}
// Bundled entry uses this function; no execution occurs when imported by tests.
export async function updaterMain(){try{console.log(JSON.stringify(await standaloneUpdater(process.argv.slice(2)),null,2));}catch(e){console.error(JSON.stringify({status:'STOPPED',code:e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'UPDATER_STOPPED_REVIEW_REQUIRED',automaticRestart:false}));process.exitCode=1;}}
