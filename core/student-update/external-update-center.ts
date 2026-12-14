import {readFile,lstat} from 'node:fs/promises';import {resolve,relative,isAbsolute,sep} from 'node:path';import type {ReleaseTrustAnchor} from './release-trust.js';import {StudentUpdateCenter,type UpdateOffer} from './update-center.js';import {updateCenterFileStore} from './update-center-store.js';import {noLinks} from './synthetic-scope.js';
/** Concrete safe Desktop host: check signed local releases in Dashboard, then
 * close the application and use the same standalone lifecycle tool for V8/V9+.
 * Never closes a live business DB from an HTTP request or executes in-server updates. */
export function createExternalUpdateCenter(input:{source:string;directory:string;offerFile:string;bindingSha256:string;root:ReleaseTrustAnchor;installedRoot:ReleaseTrustAnchor;policyFloor:number;versionFloor:number;reviewInstallation():Promise<void>;now?:()=>string}){
 const delta=relative(resolve(input.source),resolve(input.directory));if(!delta||!isAbsolute(delta)&&delta!=='..'&&!delta.startsWith('..'+sep))throw Error('UPDATE_CONTROL_MUST_BE_OUTSIDE_SWITCHED_TREE');
 const noInline=async():Promise<never>=>{throw Error('UPDATE_EXTERNAL_TOOL_REQUIRED');};
 return new StudentUpdateCenter({...input,now:input.now??(()=>new Date().toISOString()),...updateCenterFileStore(input.directory,input.bindingSha256),loadOffer:async()=>{await noLinks(input.offerFile);const s=await lstat(input.offerFile);if(!s.isFile()||s.size>4*1024**2)throw Error('UPDATE_OFFER_LIMIT');return JSON.parse(await readFile(input.offerFile,'utf8')) as UpdateOffer;},prepareVerifiedBackup:noInline,handoffToExternalUpdater:noInline},'external-tool');
}
