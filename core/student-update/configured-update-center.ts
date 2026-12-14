import {readFile,lstat} from 'node:fs/promises';import {join,dirname,resolve} from 'node:path';import {verify,createHash} from 'node:crypto';import {z} from 'zod';
import {OFFICIAL_UPDATE_ROOT} from './official-update-root.js';import {trustedReleasePublicKey,ReleaseTrustAnchorSchema,type ReleaseTrustAnchor} from './release-trust.js';import {noLinks} from './synthetic-scope.js';import {createExternalUpdateCenter} from './external-update-center.js';
const control=z.object({schema:z.literal(1),installedRoot:ReleaseTrustAnchorSchema,policyFloor:z.number().int().positive(),versionFloor:z.number().int().positive()}).strict();
/** No private config lookup. Missing official provisioning leaves the existing
 * update page safely read-only. Malformed/provisioned metadata fails closed. */
export async function configuredStudentUpdateCenter(source:string,root:ReleaseTrustAnchor|null=OFFICIAL_UPDATE_ROOT){
 if(!root)return undefined;const file=join(source,'config/student-update/public-control.json');
 try{await noLinks(file);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}
 if((await lstat(file)).size>16384)throw Error('UPDATE_PUBLIC_CONTROL_LIMIT');const envelope=JSON.parse(await readFile(file,'utf8'));
 if(!verify(null,Buffer.from(JSON.stringify(envelope.value)),trustedReleasePublicKey(root),Buffer.from(envelope.signature,'base64')))throw Error('UPDATE_PUBLIC_CONTROL_SIGNATURE_INVALID');
 const c=control.parse(envelope.value);
 // Global public release control is reusable across independent students. Only
 // local state is workspace-bound; Owner need not sign each student's path/ID.
 let policyFloor=c.policyFloor,versionFloor=c.versionFloor,localBinding='';
 const floorFile=join(source,'config/student-update/trust-floor.json');try{await noLinks(floorFile);if((await lstat(floorFile)).size>8192)throw Error('UPDATE_LOCAL_FLOOR_LIMIT');const f=z.object({schema:z.literal(1),bindingSha256:z.string().regex(/^[a-f0-9]{64}$/),policyFloor:z.number().int().positive(),versionFloor:z.number().int().positive()}).strict().parse(JSON.parse(await readFile(floorFile,'utf8')));policyFloor=Math.max(policyFloor,f.policyFloor);versionFloor=Math.max(versionFloor,f.versionFloor);localBinding=f.bindingSha256;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 const bindingSha256=createHash('sha256').update(JSON.stringify({source:resolve(source),localBinding})).digest('hex');
 return createExternalUpdateCenter({source,root,installedRoot:c.installedRoot,policyFloor,versionFloor,bindingSha256,directory:join(dirname(source),'.nexrep-update-center-'+bindingSha256.slice(0,24)),offerFile:join(source,'config/student-update/offer.json'),reviewInstallation:async()=>{await noLinks(source);}});
}
