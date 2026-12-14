import {createHash} from 'node:crypto';import {lstat,readdir} from 'node:fs/promises';import {join} from 'node:path';
import {inspectReleaseCore} from './installation-integrity.js';
import {verifyReleaseAuthority,type ReleaseAuthorityPolicy} from './release-authority.js';
import {verifyOfficialRelease,lifecycleUpgradePlan,type OfficialRelease} from './release-lifecycle.js';
import {trustedReleasePublicKey,type ReleaseTrustAnchor} from './release-trust.js';
import {studentUpdateCenterStatus} from './update-center-status.js';
export interface UpdateOffer {installed:{release:OfficialRelease;signature:string};catalog:{release:OfficialRelease;signature:string}[];policy:ReleaseAuthorityPolicy;policySignature:string;keyId:string;targetId:string}
export interface UpdateCenterPorts {
 source:string;root:ReleaseTrustAnchor;installedRoot:ReleaseTrustAnchor;policyFloor:number;versionFloor:number;now():string;
 loadOffer():Promise<UpdateOffer|null>;
 reviewInstallation():Promise<void>;
 /** Durable workspace-bound state. An implementation must use CAS, not replace a student's configuration. */
 loadState():Promise<{revision:number;planSha256:string|null;backupSha256:string|null;status:'IDLE'|'CHECKED'|'BLOCKED'|'PREPARING'|'PREPARED'|'HANDED_OFF'}>;
 saveState(expectedRevision:number,next:{planSha256:string;backupSha256:string|null;status:'CHECKED'|'BLOCKED'|'PREPARING'|'PREPARED'|'HANDED_OFF'}):Promise<number>;
 prepareVerifiedBackup(planSha256:string):Promise<{backupSha256:string;restoreVerified:true}>;
 handoffToExternalUpdater(planSha256:string,backupSha256:string):Promise<{handoffId:string}>;
}
/** No network or arbitrary file paths accepted from browser input. Root and
 * catalog are provisioned by the host; owner/license/CSRF gates stay in server. */
export class StudentUpdateCenter {
 constructor(readonly ports:UpdateCenterPorts,readonly mode:'managed-control'|'external-tool'='managed-control'){}
 async status(){const s=await this.ports.loadState();return {...studentUpdateCenterStatus(),revision:s.revision,workflow:s.status,configured:true,checkAvailable:true,mode:this.mode,officialReleaseAvailable:['CHECKED','PREPARED','HANDED_OFF'].includes(s.status),applyAvailable:this.mode==='managed-control'&&s.status==='PREPARED',automaticUpdate:false,backupSha256:s.backupSha256};}
 private async plan(){
  const offer=await this.ports.loadOffer();if(!offer)throw Error('OFFICIAL_SIGNED_RELEASE_NOT_PROVISIONED');
  const target=offer.catalog.find(s=>s.release.releaseId===offer.targetId);if(!target)throw Error('UPDATE_TARGET_MISSING');
  const authority={root:this.ports.root,policy:offer.policy,policySignature:offer.policySignature,keyId:offer.keyId,trustedPolicyFloor:this.ports.policyFloor,trustedVersionFloor:this.ports.versionFloor,now:this.ports.now()};
  const installed=verifyOfficialRelease(offer.installed.release,offer.installed.signature,trustedReleasePublicKey(this.ports.installedRoot));
  if(installed.version<this.ports.versionFloor)throw Error('UPDATE_INSTALLED_BASELINE_STALE');
  for(const item of offer.catalog)verifyReleaseAuthority({...authority,release:item.release,signature:item.signature});
  await this.ports.reviewInstallation();
  // Unknown extension compatibility cannot be approved by a remote release.
  // The standalone reviewed-extension registry owns that later decision.
  for(const name of ['extensions','student-extensions']){try{const path=join(this.ports.source,name),s=await lstat(path);if(s.isSymbolicLink()||!s.isDirectory()||(await readdir(path)).length)throw Error('UPDATE_STUDENT_EXTENSION_REVIEW_REQUIRED');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
  const local=await inspectReleaseCore(this.ports.source,[...new Set([...installed.files,...target.release.files].map(f=>f.path))]);
  const plan=lifecycleUpgradePlan({installed,target:target.release,catalog:offer.catalog.map(s=>s.release),local,platform:'desktop',appliedMigrations:installed.migrationDigests??[],targetMigrations:target.release.migrationDigests??[]});
  const planSha256=createHash('sha256').update(JSON.stringify({offer,local,policyFloor:this.ports.policyFloor,versionFloor:this.ports.versionFloor})).digest('hex');
  return {plan,planSha256};
 }
 async check(expectedRevision:number){const old=await this.ports.loadState();if(old.revision!==expectedRevision||['PREPARING','HANDED_OFF'].includes(old.status))throw Error('UPDATE_STATE_CONFLICT');const p=await this.plan();const blocked=p.plan.blockers.length>0;
  const revision=await this.ports.saveState(old.revision,{planSha256:p.planSha256,backupSha256:null,status:blocked?'BLOCKED':'CHECKED'});
  return {revision,workflow:blocked?'BLOCKED':'CHECKED',planSha256:p.planSha256,blockers:p.plan.blockers,from:p.plan.from,to:p.plan.to,applyAvailable:false};}
 async prepare(expectedRevision:number){if(this.mode!=='managed-control')throw Error('UPDATE_EXTERNAL_TOOL_REQUIRED');const s=await this.ports.loadState();if(s.revision!==expectedRevision||s.status!=='CHECKED')throw Error('UPDATE_CHECK_REQUIRED');const p=await this.plan();if(p.planSha256!==s.planSha256||p.plan.blockers.length)throw Error('UPDATE_PLAN_CHANGED');
  const reserved=await this.ports.saveState(s.revision,{planSha256:p.planSha256,backupSha256:null,status:'PREPARING'});
  const proof=await this.ports.prepareVerifiedBackup(p.planSha256);if(proof.restoreVerified!==true||!/^[a-f0-9]{64}$/.test(proof.backupSha256))throw Error('UPDATE_BACKUP_RECOVERY_UNVERIFIED');
  const revision=await this.ports.saveState(reserved,{planSha256:p.planSha256,backupSha256:proof.backupSha256,status:'PREPARED'});return {revision,workflow:'PREPARED',backupSha256:proof.backupSha256,planSha256:p.planSha256,requiresOwnerConfirmation:true};}
 async apply(expectedRevision:number,backupSha256:string,confirmed:boolean){if(this.mode!=='managed-control')throw Error('UPDATE_EXTERNAL_TOOL_REQUIRED');const s=await this.ports.loadState();if(!confirmed||s.status!=='PREPARED'||s.revision!==expectedRevision||backupSha256!==s.backupSha256||!/^[a-f0-9]{64}$/.test(backupSha256))throw Error('UPDATE_OWNER_BACKUP_CONFIRMATION_REQUIRED');const p=await this.plan();if(p.planSha256!==s.planSha256||p.plan.blockers.length)throw Error('UPDATE_PLAN_CHANGED');
  // The host must atomically consume a matching prepared backup and durable job.
  // This controller never closes its own DB or updates running server files.
  const revision=await this.ports.saveState(s.revision,{planSha256:p.planSha256,backupSha256,status:'HANDED_OFF'});
  const handoff=await this.ports.handoffToExternalUpdater(p.planSha256,backupSha256);
  return {revision,workflow:'HANDED_OFF',handoffId:handoff.handoffId,automaticRestart:false};}
 async externalHandoff(expectedRevision:number){const s=await this.ports.loadState();if(s.revision!==expectedRevision||s.status!=='CHECKED')throw Error('UPDATE_CHECK_REQUIRED');const p=await this.plan();if(p.planSha256!==s.planSha256||p.plan.blockers.length)throw Error('UPDATE_PLAN_CHANGED');return {workflow:'EXTERNAL_ACTION_REQUIRED',from:p.plan.from,to:p.plan.to,planSha256:p.planSha256,tool:'UPGRADE-V7-TO-V8.cmd',closeSystemBeforeRun:true,requiresVerifiedBackup:true,automaticExecution:false};}
}
