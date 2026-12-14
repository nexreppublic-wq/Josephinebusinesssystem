import {win32,posix} from 'node:path';
/** Pure platform acceptance preparation. No filesystem, process or platform API. */
export function platformUpgradeLayout(input:{platform:'windows'|'macos'|'railway';appRoot:string;dataRoots:string[];extensionsRoot:string;licenseRoot:string;cloud?:{project:string;environment:string;service:string;volume:string};expectedCloud?:{project:string;environment:string;service:string;volume:string}}){
  const p=input.platform==='windows'?win32:posix;
  const clean=(value:string)=>{if(!p.isAbsolute(value)||value.includes('\0'))throw new Error('ABSOLUTE_UPGRADE_PATH_REQUIRED');return p.normalize(value);};
  const app=clean(input.appRoot),license=clean(input.licenseRoot),extensions=clean(input.extensionsRoot),data=input.dataRoots.map(clean);
  const key=(v:string)=>v.toLowerCase();const nested=(root:string,child:string)=>{const d=p.relative(root,child);return !d||(!d.startsWith('..')&&!p.isAbsolute(d));};
  if(!data.length||[...data,license,extensions].some(root=>key(root)===key(app)||nested(root,app)))throw new Error('PROTECTED_ROOT_CONTAINS_OFFICIAL_CORE');
  if(input.platform==='railway'){
    if(!input.cloud||!input.expectedCloud||['project','environment','service','volume'].some(k=>input.cloud![k as keyof typeof input.cloud]!==input.expectedCloud![k as keyof typeof input.expectedCloud]||!input.cloud![k as keyof typeof input.cloud]))throw new Error('CLOUD_INSTALLATION_BINDING_MISMATCH');
    if(data.some(root=>nested(app,root))||nested(app,license))throw new Error('CLOUD_PERSISTENT_ROOT_INSIDE_APP');
  }
  return {platform:input.platform,officialCoreRoot:app,protectedRoots:[...new Set([...data,extensions,license])],licenseAction:'PRESERVE_EXISTING_IDENTITY_NO_ACTIVATION',
    backupPolicy:'stop all writers; snapshot all protected roots and matching core; verify restore before switching',
    requires:[...new Set(['signed trusted catalog','core three-way conflict check','consistent whole-data backup','restored DB and extensions verification',input.platform==='railway'?'same project/environment/service/volume and Cloud readiness guard':'same private OS License profile'])],
    productionApplyAvailable:false,realPlatformE2E:'NOT VERIFIED'};
}
