import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {CloudOwnerStore} from './owner-store.ts';
import {prepareNormalCloudShutdown,prepareVerifiedInitialCloudRecovery,sealNormalCloudShutdown,resumeVerifiedNormalCloudBoot,isNormalCloudShutdownSealed,inspectCloudCrashResidue,prepareVerifiedInterruptedBusinessResume,clearDeadCloudControlResidue} from '../../core/student-update/cloud-clean-restart.ts';
import { runCloudControlAdmission } from '../../core/student-update/cloud-control-admission.ts';
import { readFile, lstat, realpath, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FCloudJointSession, F_CLOUD_WRITERS, startFCloudJointBusiness } from '../../apps/dashboard/student-cloud-joint-entry.ts';
import { CloudUpgradeCoordinator } from '../../core/student-update/cloud-coordination.ts';
import { CloudWriterRegistry } from '../../core/student-update/cloud-writer-registry.ts';
import { PersistentCloudMaintenanceFence } from '../../core/student-update/persistent-cloud-fence.ts';
import { cloudVolumeBindingSha256 } from '../../core/student-update/cloud-extension-layout.ts';
import { readCloudReleaseMigrations } from '../../core/student-update/cloud-startup-schema.ts';
import { fileURLToPath } from 'node:url';
import { CloudLicenseController, configureCloudLicenseRuntime, LicenseError, loadLicensePolicy } from '../../student-license.mjs';
import { requireLicensedStudentDistribution } from './license-preflight.mjs';
import { DeploymentError, deploymentConfiguration, mountTableContains } from './config.mjs';
import { startupFailureDiagnostic, shutdownFailureDiagnostic } from './startup-diagnostic.mjs';

const appRoot = fileURLToPath(new URL('../../', import.meta.url));
let startupStage = 'CONFIGURATION';
async function validateMountedVolume(config) {
  if (process.platform !== 'linux') throw new DeploymentError('LINUX_CONTAINER_REQUIRED');
  if (!mountTableContains(await readFile('/proc/self/mountinfo', 'utf8'), config.root)) throw new DeploymentError('PERSISTENT_VOLUME_NOT_MOUNTED');
  const stat = await lstat(config.root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(config.root) !== config.root) throw new DeploymentError('VOLUME_DIRECTORY_INVALID');
}
async function start() {
  startupStage = 'CONFIGURATION';
  const config = deploymentConfiguration(process.env, appRoot);
  startupStage = 'VOLUME_MOUNT';
  await validateMountedVolume(config);
  startupStage = 'DISTRIBUTION_POLICY';
  await requireLicensedStudentDistribution(appRoot);
  Object.assign(process.env, config.environment);
  const { inspectStudentVolume, inspectStudentBusinessReady, markStudentBusinessReady, prepareStudentStorage } = await import('./storage.ts');
  startupStage = 'VOLUME_INSPECTION';
  const { fresh } = await inspectStudentVolume(config);
  startupStage = 'LICENSE_IDENTITY';
  const license = new CloudLicenseController({
    directory: config.paths.license, policy: loadLicensePolicy(appRoot),
    binding: { projectId: config.projectId, environmentId: config.environmentId, serviceId: config.serviceId },
    create: fresh,
  });
  configureCloudLicenseRuntime(license);
  const control = work => runCloudControlAdmission({volumeRoot:config.root,binding:{projectId:config.projectId,environmentId:config.environmentId,serviceId:config.serviceId},allowFreshBootstrap:fresh},work);
  // Owner/License requests can occur while a first installation has only the
  // strictly allowlisted License and Owner claim records. Re-inspect on every
  // operation so unknown residue still fails closed. Once the READY marker
  // exists, all operations continue through the persistent maintenance fence.
  const licenseOperation = async work => {
    const current = await inspectStudentVolume(config);
    if (current.fresh) { license.assertIdentity(); return work(); }
    return control(work);
  };
  const { createCloudLicenseGateway } = await import('./license-gateway.ts');
  const { loadPreviewOwnerAuthConfig } = await import('../../apps/dashboard/preview-owner-auth.ts');
  let businessSession;
  async function coldContext(registry){
    const origin=JSON.parse(await readFile(join(appRoot,'.cloud-build/origin.json'),'utf8'));
    const marker=JSON.parse(await readFile(join(config.root,'student-volume.json'),'utf8'));
    const migrations=await readCloudReleaseMigrations(join(appRoot,'database/migrations'));
    return {volumeRoot:config.root,binding:{projectId:config.projectId,environmentId:config.environmentId,serviceId:config.serviceId,volumeId:marker.volumeId},registry,license,coreSha256:origin.referenceCoreSHA256,
      migrationsSha256:createHash('sha256').update(JSON.stringify(migrations.map(m=>({id:m.id,sha256:createHash('sha256').update(m.sql).digest('hex')})))).digest('hex')};
  }
  let coldResumed=false,initialRecoveryNeeded=false,existingColdContext;
  // Business-ready interrupted shutdown: FENCED without receipt, a boot claim
  // left by a killed restart, or a hard-crash residue on a RUNNING Volume.
  let interruptedResume,claimedError;
  if(!fresh){
    startupStage = 'EXISTING_VOLUME_RESUME';
    const marker=JSON.parse(await readFile(join(config.root,'student-volume.json'),'utf8'));
    const binding={projectId:config.projectId,environmentId:config.environmentId,serviceId:config.serviceId,volumeId:marker.volumeId};
    // Single Railway replica: on a business-ready Volume, locks and uncommitted
    // pending files of the previous (dead) container are cleared before use.
    if(await inspectStudentBusinessReady(config,license.assertIdentity().id)){
      const cleared=await clearDeadCloudControlResidue({volumeRoot:config.root,bindingSha256:cloudVolumeBindingSha256(binding)});
      if(cleared.length)console.log(`CLOUD_CONTROL_RESIDUE_CLEARED COUNT=${cleared.length}`);
    }
    const fence=await PersistentCloudMaintenanceFence.openExisting(join(config.root,'upgrade-control'),cloudVolumeBindingSha256(binding),license);
    const registry=await CloudWriterRegistry.openExisting(fence,F_CLOUD_WRITERS);
    existingColdContext=await coldContext(registry);
    try{coldResumed=await resumeVerifiedNormalCloudBoot(existingColdContext);}
    catch(error){
      if(error instanceof Error&&error.message==='CLOUD_COLD_NORMAL_RECEIPT_MISSING')initialRecoveryNeeded=true;
      else if(error instanceof Error&&error.message==='CLOUD_COLD_BOOT_ALREADY_CLAIMED'){interruptedResume='CLAIMED';claimedError=error;}
      else throw error;
    }
    if(!coldResumed&&!initialRecoveryNeeded&&!interruptedResume&&await inspectCloudCrashResidue(existingColdContext))interruptedResume='RUNNING';
  }
  // On a fresh Volume, License startup verification must run before Owner
  // claim storage creates private-config/. The fresh-control admission gate
  // intentionally allows only license/ and lost+found before the Volume
  // marker exists; do not widen that gate to accept other directories.
  let freshLicenseStartupAttempted=false;
  if(fresh){
    startupStage = 'LICENSE_STARTUP_VERIFY';
    freshLicenseStartupAttempted=true;
    // inspectStudentVolume has just rejected unknown top-level/Owner-auth
    // entries, and CloudLicenseController validates the persisted identity's
    // exact Railway binding. A partial first-run residue has no READY marker,
    // so the existing-Volume admission wrapper is intentionally inapplicable.
    try { await license.refresh({ startup: true }); }
    catch (error) { if (!(error instanceof LicenseError)) throw error; }
  }
  let gateway;
  let shutdown;
  const stop = (exitCode = 0) => {
    if (shutdown) return shutdown;
    // Each unsealed stop prints one fixed line; the next start resumes it.
    const deadline = setTimeout(() => { console.error(shutdownFailureDiagnostic({code:'CLOUD_SHUTDOWN_DEADLINE'})); process.exit(1); }, 25_000); deadline.unref();
    shutdown = Promise.resolve().then(async()=>{
      let intent;let preparationError;let sealedContext;
      if(exitCode===0&&businessSession){try{const context=await coldContext(businessSession.writers);if(await isNormalCloudShutdownSealed(context))sealedContext=context;else intent=await prepareNormalCloudShutdown(context);}catch(error){preparationError=error;}}
      else if(businessSession)console.error(shutdownFailureDiagnostic({code:'CLOUD_FATAL_STOP_UNSEALED'}));
      await gateway?.stop();
      if(preparationError)throw preparationError;
      if(sealedContext&&!await isNormalCloudShutdownSealed(sealedContext))throw Error('CLOUD_COLD_SEALED_SHUTDOWN_CHANGED');
      if(intent)await sealNormalCloudShutdown(intent);
    }).then(
      () => { process.exitCode = exitCode; }, error => { console.error(shutdownFailureDiagnostic(error)); process.exitCode = 1; },
    ).finally(() => clearTimeout(deadline));
    return shutdown;
  };
  let ownerStore;
  const ownerAuthDirectory=join(config.paths.privateConfig,'owner-auth');
  startupStage = 'OWNER_AUTH';
  if(config.ownerSetupEmail){
    await mkdir(ownerAuthDirectory,{recursive:true,mode:0o700});
    ownerStore=await CloudOwnerStore.open({directory:ownerAuthDirectory,
    binding:{projectId:config.projectId,environmentId:config.environmentId,serviceId:config.serviceId,installationId:license.assertIdentity().id},
    expectedEmail:config.ownerSetupEmail,create:fresh});
  } else if(existsSync(join(ownerAuthDirectory,'cloud-owner.json')))throw new DeploymentError('OWNER_AUTH_MODE_CONFLICT');
  const ownerAuthConfig=ownerStore?await ownerStore.authConfig(config.publicOrigin):loadPreviewOwnerAuthConfig(process.env);
  if(initialRecoveryNeeded||interruptedResume){
    // Business-ready Volumes never take the first-start recovery below.
    startupStage='INTERRUPTED_SHUTDOWN_RESUME';
    if(await inspectStudentBusinessReady(config,license.assertIdentity().id)){
      interruptedResume??='FENCED';initialRecoveryNeeded=false;
    }else if(interruptedResume==='CLAIMED')throw claimedError;
    else interruptedResume=undefined; // RUNNING before business-ready: unchanged behavior.
  }
  if(interruptedResume){
    startupStage='INTERRUPTED_SHUTDOWN_RESUME';
    const identity=license.assertIdentity();
    if(!ownerStore||!ownerAuthConfig||ownerStore.binding.installationId!==identity.id)throw new DeploymentError('INTERRUPTED_RESUME_OWNER_OR_LICENSE_BINDING_MISMATCH');
    const permit=await prepareVerifiedInterruptedBusinessResume(existingColdContext,{ownerInstallationId:ownerStore.binding.installationId,businessReady:await inspectStudentBusinessReady(config,identity.id),from:interruptedResume,verifyStorage:()=>prepareStudentStorage(config,license,stage=>{startupStage=stage;})});
    startupStage='INTERRUPTED_SHUTDOWN_RESUME';
    await existingColdContext.registry.resumeVerifiedInterruptedBusiness(permit);coldResumed=true;
    console.log(`CLOUD_INTERRUPTED_SHUTDOWN_RESUMED FROM=${permit.from}`);
  }
  if(initialRecoveryNeeded){
    startupStage='INITIAL_BUSINESS_RECOVERY';
    const identity=license.assertIdentity();
    if(!ownerStore||!ownerAuthConfig||ownerStore.binding.installationId!==identity.id)throw new DeploymentError('INITIAL_RECOVERY_OWNER_OR_LICENSE_BINDING_MISMATCH');
    const businessReady=await inspectStudentBusinessReady(config,identity.id);
    const permit=await prepareVerifiedInitialCloudRecovery(existingColdContext,{ownerInstallationId:ownerStore.binding.installationId,businessReady,verifyStorage:()=>prepareStudentStorage(config,license,stage=>{startupStage=stage;})});
    await existingColdContext.registry.resumeVerifiedInitialCloudRecovery(permit);coldResumed=true;
  }
  startupStage = 'GATEWAY_CREATION';
  gateway = createCloudLicenseGateway({
    runLicenseOperation: licenseOperation,
    license, authConfig: ownerAuthConfig,
    ownerSetup:ownerStore?{store:ownerStore,expectedEmail:config.ownerSetupEmail,publicOrigin:config.publicOrigin}:undefined,
    validateStorage: () => validateMountedVolume(config),
    onFatal: () => { void stop(1); },
    startBusiness: async auth => {
      try{
        license.assertReady();startupStage='STORAGE_ADMISSION';
        const current=await inspectStudentVolume(config);
        if(current.fresh&&current.recovering){
          const identity=license.assertIdentity(),configured=ownerStore&&await ownerStore.authConfig(config.publicOrigin);
          if(!configured||ownerStore.binding.installationId!==identity.id)throw new DeploymentError('INITIALIZATION_OWNER_OR_LICENSE_BINDING_MISMATCH');
        }
        // Fresh initialization has its own strict re-read inspection. An
        // INITIALIZING marker resumes only after exact binding and Owner checks.
        const observe=(stage)=>{startupStage=stage;};
        if(fresh)await prepareStudentStorage(config,license,observe);
        else await control(()=>prepareStudentStorage(config,license,observe));
        license.assertReady();startupStage='DASHBOARD_OPEN';
        const { startProductionDashboard } = await import('../../apps/dashboard/production-server.ts');
        const marker = JSON.parse(await readFile(join(config.root, 'student-volume.json'), 'utf8'));
        const binding = { projectId: config.projectId, environmentId: config.environmentId, serviceId: config.serviceId, volumeId: marker.volumeId };
        const fence = await PersistentCloudMaintenanceFence.openExisting(join(config.root, 'upgrade-control'), cloudVolumeBindingSha256(binding), license);
        const writers = await CloudWriterRegistry.openExisting(fence, F_CLOUD_WRITERS);
        const session = new FCloudJointSession(license, new CloudUpgradeCoordinator(license, fence), writers, config.root, binding, await readCloudReleaseMigrations(join(appRoot, 'database/migrations')));
        const runtime = await startFCloudJointBusiness({ auth, session, openBusiness: ({ auth, listen, session }) => startProductionDashboard({ auth, listen, cloudSession: session }) });
        await markStudentBusinessReady(config,license.assertIdentity().id);
        businessSession=session;return runtime;
      }catch(error){console.error(startupFailureDiagnostic(startupStage,error));throw error;}
    },
  });
  startupStage = 'LISTENER_START';
  await new Promise((done, reject) => {
    gateway.server.once('error', reject); gateway.server.listen(config.port, '0.0.0.0', done);
  }).catch(async error => { await stop(1); throw error; });
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
  // One startup verification of an existing profile; no automatic OTP or activation.
  // Fresh profiles remain restricted without touching business storage.
  startupStage = 'LICENSE_STARTUP_VERIFY';
  try { if(!coldResumed&&!freshLicenseStartupAttempted)await control(() => license.refresh({ startup: true })); await gateway.startVerifiedBusiness(); }
  catch (error) {
    if (!(error instanceof LicenseError)) { await stop(1); throw error; }
    console.log('CLOUD_LICENSE_ONBOARDING_REQUIRED');
  }
}
void start().catch(error => {
  console.error(startupFailureDiagnostic(startupStage, error));
  process.exitCode = 1;
});
