import {createHash,verify} from "node:crypto";
import {planStudentUpgrade,type ReleaseInventory,type ReleaseFile} from "./upgrade-preflight.js";
export interface OfficialRelease extends ReleaseInventory { version:number; sourceCommit:string; fingerprint:string; migrationDigests?:readonly MigrationDeclaration[] }
export interface MigrationDeclaration {id:string;sha256:string}
export function inventoryFingerprint(files: readonly ReleaseFile[]) {
  return createHash("sha256").update([...files].sort((a,b)=>a.path.localeCompare(b.path)).map(f=>`${f.path}\0${f.sha256}\n`).join("")).digest("hex");
}
export function verifyOfficialRelease(release:OfficialRelease,signature:string,publicKey:string){
  if(!Number.isSafeInteger(release.version)||release.version<1||! /^[a-f0-9]{40}$/.test(release.sourceCommit)
    ||release.fingerprint!==inventoryFingerprint(release.files))throw new Error("RELEASE_INTEGRITY_INVALID");
  // Exercise the same path/duplicate validation used by the three-way planner.
  planStudentUpgrade({baseline:release,target:release,local:release.files,platform:"desktop"});
  if(!verify(null,Buffer.from(JSON.stringify(release)),publicKey,Buffer.from(signature,"base64")))throw new Error("RELEASE_SIGNATURE_INVALID");
  return release;
}
export function lifecycleUpgradePlan(input:{
  installed:OfficialRelease;target:OfficialRelease;catalog:readonly OfficialRelease[];local:readonly ReleaseFile[];
  platform:"desktop"|"railway";appliedMigrations:readonly MigrationDeclaration[];
  targetMigrations:readonly MigrationDeclaration[];
}){
  const releaseIds=new Set<string>();
  for(const release of [input.installed,...input.catalog]){
    if(!Number.isSafeInteger(release.version)||release.version<1||release.fingerprint!==inventoryFingerprint(release.files))throw new Error("RELEASE_INTEGRITY_INVALID");
    if(releaseIds.has(release.releaseId))throw new Error("RELEASE_CATALOG_DUPLICATE");releaseIds.add(release.releaseId);
  }
  if(input.target.version<=input.installed.version)throw new Error("UPGRADE_DIRECTION_INVALID");
  const ordered=input.catalog.filter(r=>r.version>input.installed.version&&r.version<=input.target.version).sort((a,b)=>a.version-b.version);
  if(!ordered.length||ordered.at(-1)?.releaseId!==input.target.releaseId)throw new Error("UPGRADE_TARGET_NOT_IN_CATALOG");
  if(new Set(ordered.map(r=>r.version)).size!==ordered.length)throw new Error("RELEASE_VERSION_AMBIGUOUS");
  ordered.forEach((release,index)=>{if(release.version!==input.installed.version+index+1)throw new Error("UPGRADE_COMPATIBILITY_CHAIN_MISSING");});
  if(input.target.fingerprint!==ordered.at(-1)?.fingerprint)throw new Error("UPGRADE_TARGET_MISMATCH");
  const migrations:MigrationDeclaration[]=[];
  const seen=new Set<string>();
  for(const migration of input.targetMigrations){
    if(!/^\d{4}_[A-Za-z0-9_-]+$/.test(migration.id)||!/^[a-f0-9]{64}$/.test(migration.sha256)||seen.has(migration.id))throw new Error("MIGRATION_DECLARATION_INVALID");
    seen.add(migration.id);
  }
  if(input.appliedMigrations.length>input.targetMigrations.length)throw new Error("MIGRATION_DOWNGRADE_FORBIDDEN");
  input.appliedMigrations.forEach((old,i)=>{
    const next=input.targetMigrations[i];if(!next||next.id!==old.id||next.sha256!==old.sha256)throw new Error("APPLIED_MIGRATION_CHANGED");
  });
  const remaining=input.targetMigrations.slice(input.appliedMigrations.length);
  for(let i=1;i<input.targetMigrations.length;i++)if(input.targetMigrations[i-1]!.id>=input.targetMigrations[i]!.id)throw new Error("MIGRATION_ORDER_INVALID");
  migrations.push(...remaining);
  const preflight=planStudentUpgrade({baseline:input.installed,target:input.target,local:input.local,platform:input.platform});
  const chainBlockers:string[]=[];let previous:OfficialRelease=input.installed;
  for(const release of ordered){
    if(release.contractVersion!==previous.contractVersion)chainBlockers.push(`CONTRACT_REVIEW_REQUIRED:${release.releaseId}`);
    if(previous.migrations.some((id,index)=>release.migrations[index]!==id))chainBlockers.push(`MIGRATION_HISTORY_REWRITTEN:${release.releaseId}`);
    previous=release;
  }
  const declarationMatches=JSON.stringify(input.target.migrations)===JSON.stringify(input.targetMigrations.map(m=>m.id))
    &&JSON.stringify(input.installed.migrations)===JSON.stringify(input.appliedMigrations.map(m=>m.id));
  return {...preflight,releasePath:ordered.map(r=>r.releaseId),migrationPlan:migrations,
    requiresVerifiedReleaseSignatures:true,trustAnchorConfigured:false,
    migrationExecution:"NOT_IMPLEMENTED_REQUIRES_APPROVAL",restoreRequired:true,
    licenseIdentityPolicy:"PRESERVE_EXISTING_IDENTITY_NEVER_ACTIVATE_NEW_SLOT",
    backupDomains:["official-core","extensions","business-data","brain-theme","approvals","provider-vault","private-license-profile"],
    blockers:[...preflight.blockers,...chainBlockers,...(!declarationMatches?["MIGRATION_INVENTORY_MISMATCH"]:[])],
    status:preflight.status==="BLOCKED"||chainBlockers.length||migrations.length||!declarationMatches?"BLOCKED":"PLAN_ONLY"};
}
