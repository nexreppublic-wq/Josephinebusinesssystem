import {migrateDesktopStaging} from './desktop-signed-migration.js';
import {lstat,readFile,readdir,mkdir} from 'node:fs/promises';import {join,isAbsolute,resolve} from 'node:path';import {createHash,verify} from 'node:crypto';
import {executeDesktopUpgrade,finalizeDesktopUpgrade,type DesktopMaintenancePort} from '../../../core/student-update/desktop-lifecycle.js';
import {verifyReleaseAuthority,type ReleaseAuthorityPolicy} from '../../../core/student-update/release-authority.js';import type {OfficialRelease} from '../../../core/student-update/release-lifecycle.js';
import {trustedReleasePublicKey,type ReleaseTrustAnchor} from '../../../core/student-update/release-trust.js';import {noLinks,writeDurableJson} from '../../../core/student-update/synthetic-scope.js';import {isStudentOwnedPath} from '../../../core/student-update/upgrade-preflight.js';
import {inspectV7Installation,V7_MANIFEST_SHA256} from './installation-probe.mjs';
const hash=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
export interface DeliveryPackage {installed:{release:OfficialRelease;signature:string};catalog:{release:OfficialRelease;signature:string}[];targetId:string;policy:ReleaseAuthorityPolicy;policySignature:string;keyId:string}
export async function readPublicPackage(packageRoot:string){
 await noLinks(packageRoot);const p=join(packageRoot,'release-package.json');await noLinks(p);const s=await lstat(p);if(!s.isFile()||s.size>4*1024**2)throw Error('UPDATER_PUBLIC_PACKAGE_INVALID');return JSON.parse(await readFile(p,'utf8')) as DeliveryPackage;
}
/** Explicit one-company operation; defaults never locate a real License profile.
 * Signer policy is verified before payload reads/maintenance. Public bootstrap
 * roots/tool authorization must be supplied independently of the package. */
export async function runWindowsProductUpgrade(input:{source:string;profile:string;workspace:string;packageRoot:string;root:ReleaseTrustAnchor;installedRoot:ReleaseTrustAnchor;trustedPolicyFloor:number;trustedVersionFloor:number;now:string;
 databaseRelativePath?:string;
 reviewedExtensions:{path:string;sha256:string}[];backupKey:Buffer;bindingSha256:string;maintenance:DesktopMaintenancePort;
 commitTrustedFloor(version:number,releaseId:string,policySequence:number):Promise<void>;
}){
 if(process.platform!=='win32'||![input.source,input.profile,input.workspace,input.packageRoot].every(isAbsolute))throw Error('UPDATER_WINDOWS_EXPLICIT_ROOTS_REQUIRED');
 const offer=await readPublicPackage(input.packageRoot),keys=new Map<string,ReleaseTrustAnchor>();
 for(const r of offer.catalog){const a=verifyReleaseAuthority({root:input.root,policy:offer.policy,policySignature:offer.policySignature,keyId:offer.keyId,release:r.release,signature:r.signature,trustedPolicyFloor:input.trustedPolicyFloor,trustedVersionFloor:input.trustedVersionFloor,now:input.now});keys.set(r.release.releaseId,a.signer);}
 const target=offer.catalog.find(r=>r.release.releaseId===offer.targetId);if(!target)throw Error('UPDATER_TARGET_NOT_FOUND');
 // The final payload must contain startup admission; a bare prototype Core isn't
 // an executable student delivery. It is still never called a released build.
 if(!target.release.files.some(f=>f.path==='student-update-guard.mjs')||!target.release.files.some(f=>f.path==='START.mjs'))throw Error('UPDATER_STARTUP_GUARD_NOT_PACKAGED');
 const payloadRoot=join(input.packageRoot,'payload');await noLinks(payloadRoot);const payload=new Map<string,Uint8Array>();let total=0;
 for(const f of target.release.files){if(isStudentOwnedPath(f.path))throw Error('UPDATER_STUDENT_PAYLOAD_REJECTED');const p=join(payloadRoot,f.path);await noLinks(p);const s=await lstat(p);if(!s.isFile()||s.size>128*1024**2||(total+=s.size)>256000000)throw Error('UPDATER_PAYLOAD_LIMIT');const b=await readFile(p);if(hash(b)!==f.sha256)throw Error('UPDATER_PAYLOAD_CHANGED');payload.set(f.path,b);}
 const review=async()=>{
  if(offer.installed.release.version===7){const result=await inspectV7Installation(input.source,{manifestSha256:V7_MANIFEST_SHA256,reviewedExtensions:input.reviewedExtensions});if(result.status!=='IDENTIFIED_READ_ONLY')throw Error('UPDATER_V7_CONFLICT_OR_UNKNOWN_EXTENSION');return;}
  const known=new Set(offer.installed.release.files.map(f=>f.path)),extensions=new Map(input.reviewedExtensions.map(f=>[f.path,f.sha256]));
  async function scan(dir:string,prefix=''){for(const name of await readdir(dir)){const p=prefix?prefix+'/'+name:name,full=join(dir,name);await noLinks(full);const s=await lstat(full);
   if(/^(extensions|student-extensions)(\/|$)/.test(p)){if(s.isDirectory())await scan(full,p);else if(extensions.get(p)!==hash(await readFile(full)))throw Error('UPDATER_UNKNOWN_EXTENSION');continue;}
   if(isStudentOwnedPath(p))continue;if(s.isDirectory())await scan(full,p);else if(!known.has(p)&&p!=='.student-export-manifest.json')throw Error('UPDATER_UNKNOWN_CORE_FILE');}}
  await scan(input.source);
 };
 await noLinks(input.workspace);const result=await executeDesktopUpgrade({...input,installed:offer.installed,catalog:offer.catalog,targetId:offer.targetId,trustAnchor:input.root,installedTrustAnchor:input.installedRoot,catalogTrustAnchors:keys,payload,reviewInstallation:review,migrateStaged:(root,ids)=>migrateDesktopStaging(root,input.databaseRelativePath??'storage/development-postgres',offer.installed.release.migrationDigests??[],target.release.migrationDigests??[],ids)});
 if(result.status!=='CANDIDATE_APPLIED'||!('journalSha256' in result))return result;
 const finalized=await finalizeDesktopUpgrade({work:result.work,source:input.source,profile:input.profile,bindingSha256:input.bindingSha256,journalSha256:result.journalSha256!,verifyRestored:input.maintenance.verifyRestored,commitTrustedFloor:(v,id)=>input.commitTrustedFloor(v,id,offer.policy.sequence),backupKey:input.backupKey});
 return {...finalized,work:result.work,backupSha256:result.backupSha256,releaseId:offer.targetId};
}
/** Tool metadata is root-signed too: an untrusted manifest cannot choose an
 * executable verifier, a relaxed baseline, a different profile or trusted floor. */
export function verifyUpdaterControl(value:unknown,signature:string,root:ReleaseTrustAnchor){
 if(!verify(null,Buffer.from(JSON.stringify(value)),trustedReleasePublicKey(root),Buffer.from(signature,'base64')))throw Error('UPDATER_CONTROL_SIGNATURE_INVALID');return value;
}
