import {readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {z} from 'zod';
import {inspectV7Installation} from './installation-probe.mjs';
import {assertSyntheticIdentityScope,noLinks,ownedPath,disjointSyntheticPaths} from '../../../core/student-update/synthetic-scope.js';
import {inspectReleaseCore} from '../../../core/student-update/installation-integrity.js';
import {executeOfflineDirectoryUpgrade,recoverOfflineDirectoryUpgrade} from '../../../core/student-update/offline-directory-upgrade.js';
import {verifyOfficialRelease,type OfficialRelease} from '../../../core/student-update/release-lifecycle.js';
import {ReleaseTrustAnchorSchema,trustedReleasePublicKey} from '../../../core/student-update/release-trust.js';
import {isStudentOwnedPath} from '../../../core/student-update/upgrade-preflight.js';
const signed=z.object({release:z.custom<OfficialRelease>(v=>v!==null&&typeof v==='object'),signature:z.string().max(2048)}).strict();
const file=z.object({path:z.string().max(512),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const operation=z.object({workspace:z.string(),source:z.string(),syntheticProfile:z.string(),payloadRoot:z.string(),databaseRelativePath:z.string(),baselineManifestSha256:z.string().regex(/^[a-f0-9]{64}$/),reviewedExtensions:z.array(file).max(1024),installed:signed,catalog:z.array(signed).max(100),targetId:z.string().max(128),trustAnchor:ReleaseTrustAnchorSchema}).strict();
/** Candidate end-to-end adapter. A real installation is refused BEFORE any
 * identity/database read; this cannot be enabled by NODE_ENV or inherited env. */
export async function executeWindowsSyntheticUpgrade(raw:unknown){
 const input=operation.parse(raw);
 const scope=await assertSyntheticIdentityScope(resolve(input.workspace),input.syntheticProfile);
 const source=ownedPath(scope.workspace,input.source),payloadRoot=ownedPath(scope.workspace,input.payloadRoot);
 disjointSyntheticPaths([source,payloadRoot,scope.profile]);await noLinks(source);await noLinks(payloadRoot);
 const inspection=await inspectV7Installation(source,{manifestSha256:input.baselineManifestSha256,reviewedExtensions:input.reviewedExtensions});
 if(inspection.status!=='IDENTIFIED_READ_ONLY')throw Error('WINDOWS_UPGRADE_CONFLICT_OR_UNKNOWN_EXTENSION');
 const key=trustedReleasePublicKey(input.trustAnchor);
 verifyOfficialRelease(input.installed.release,input.installed.signature,key);
 for(const r of input.catalog)verifyOfficialRelease(r.release,r.signature,key);
 const target=input.catalog.find(r=>r.release.releaseId===input.targetId)?.release;
 if(!target||target.files.some(f=>isStudentOwnedPath(f.path)))throw Error('WINDOWS_RELEASE_INVALID');
 const files=await inspectReleaseCore(payloadRoot,target.files.map(f=>f.path));
 if(files.length!==target.files.length||files.some(f=>target.files.find(t=>t.path===f.path)?.sha256!==f.sha256))throw Error('WINDOWS_PAYLOAD_INVALID');
 const payload=new Map<string,Uint8Array>();for(const f of files)payload.set(f.path,await readFile(join(payloadRoot,f.path)));
 // The existing authenticated SQL/backup/restore/rename executor owns all writes.
 return executeOfflineDirectoryUpgrade({...input,source,syntheticProfile:scope.profile,workspace:scope.workspace,payload});
}
export async function recoverWindowsSyntheticUpgrade(workspace:string,syntheticProfile:string,rollback=false){
 await assertSyntheticIdentityScope(workspace,syntheticProfile);
 return recoverOfflineDirectoryUpgrade(workspace,syntheticProfile,rollback);
}
