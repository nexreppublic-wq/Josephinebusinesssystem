import {readFile,readdir,lstat} from 'node:fs/promises';import {join,resolve} from 'node:path';
import {PersistentCloudMaintenanceFence} from './persistent-cloud-fence.js';
import {cloudVolumeBindingSha256} from './cloud-extension-layout.js';
import {noLinks} from './synthetic-scope.js';
/** Shared admission for F's control plane (License refresh/OTP/activation and
 * startup storage validation). This grants NO business/License authorization:
 * F retains Owner/CSRF, signed identity, freshness and activation checks.
 * Refresh must work when the old License is expired, hence this barrier checks
 * maintenance state, not business readiness. No handles outlive work(). */
export async function runCloudControlAdmission<T>(input:{volumeRoot:string;binding:{projectId:string;environmentId:string;serviceId:string};allowFreshBootstrap:boolean},work:()=>Promise<T>):Promise<T>{
 const root=resolve(input.volumeRoot);await noLinks(root);const marker=join(root,'student-volume.json');let value;
 try{await noLinks(marker);const s=await lstat(marker);if(!s.isFile()||s.size>16384)throw Error('CLOUD_CONTROL_VOLUME_INVALID');value=JSON.parse(await readFile(marker,'utf8'));}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
  // Explicit fresh onboarding only. Never treat an interrupted/unknown Volume
  // or missing existing control directory as an unlicensed fresh installation.
  if(!input.allowFreshBootstrap||(await readdir(root)).some(n=>!['license','lost+found'].includes(n)))throw Error('CLOUD_CONTROL_EXISTING_VOLUME_REQUIRED');return work();
 }
 if(value.version!==2||value.state!=='READY'||Object.entries(input.binding).some(([k,v])=>value[k]!==v)||typeof value.volumeId!=='string')throw Error('CLOUD_CONTROL_VOLUME_CONFLICT');
 const fence=await PersistentCloudMaintenanceFence.openExisting(join(root,'upgrade-control'),cloudVolumeBindingSha256({...input.binding,volumeId:value.volumeId}),{assertReady(){/* admission only; caller separately authorizes License/business */}});
 return fence.runAdmitted(work);
}
