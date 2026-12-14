/** Public, read-only state. A candidate is never advertised as an official release. */
export function studentUpdateCenterStatus(){
  return {schemaVersion:1,channel:'ISOLATED_CANDIDATE',status:'BLOCKED',officialReleaseAvailable:false,
    applyAvailable:false,automaticUpdate:false,
    blockers:['OFFICIAL_SIGNED_RELEASE_NOT_PROVISIONED','PLATFORM_BACKUP_AND_RECOVERY_ACCEPTANCE_REQUIRED'],
    supportedVersionArchitecture:['V7','V8','V9','V10','V15+'],
    protectedDomains:['company-brain','crm','employee-memory','brand-theme','models','api-configuration','approvals','license-identity','student-extensions'],
    licenseAction:'PRESERVE_EXISTING_NO_ACTIVATION',conflictPolicy:'STOP_NEVER_OVERWRITE',
    platformStatus:{windows:'SYNTHETIC_ONLY',macos:'NOT_VERIFIED',railway:'NOT_VERIFIED'}} as const;
}
