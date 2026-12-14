import type {IncomingMessage} from 'node:http';
import {posix} from 'node:path';
import {dashboardStaticAssets,type FrozenStaticAsset,type FrozenStaticAssetCatalog} from './static-assets.js';
import type {CloudReadOnlyQueryId} from '../../core/student-update/cloud-read-only-query.js';

export type CloudRequestAdmission=
  |Readonly<{kind:'STATIC';path:string;asset:FrozenStaticAsset}>
  |Readonly<{kind:'READ_ONLY';queryId:CloudReadOnlyQueryId}>
  |Readonly<{kind:'PERSISTENT'}>;

const persistent=Object.freeze({kind:'PERSISTENT'} as const);
const cache=new WeakMap<object,{catalog:FrozenStaticAssetCatalog;result:CloudRequestAdmission}>();
const unicodeSlash=/[\u2044\u2215\u29f8\uff0f\uff3c]/u;
const safeStaticVersionQuery=/^v=[A-Za-z0-9._-]{1,64}$/;
export const StrictUuidPattern='[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
export const StrictUuid=new RegExp(`^${StrictUuidPattern}$`,'i');

function staticPath(raw:string){
  try{
    if(!raw.startsWith('/')||raw.length>2048||raw.includes('#'))return null;
    const queryAt=raw.indexOf('?');
    const rawPath=queryAt===-1?raw:raw.slice(0,queryAt);
    const rawQuery=queryAt===-1?'':raw.slice(queryAt+1);
    if(queryAt!==-1&&!safeStaticVersionQuery.test(rawQuery))return null;
    let decoded=rawPath;
    for(let pass=0;pass<4;pass++){
      if(decoded.includes('\\')||decoded.includes('\0')||decoded.includes('//')||unicodeSlash.test(decoded))return null;
      const next=decodeURIComponent(decoded);
      if(next===decoded)break;
      decoded=next;
    }
    if(/%[0-9a-f]{2}/i.test(decoded)||decoded.includes('\\')||decoded.includes('\0')||decoded.includes('//')||unicodeSlash.test(decoded))return null;
    const segments=decoded.split('/');
    if(segments.some((part,index)=>index>0&&(!part||part==='.'||part==='..'||part.endsWith('.'))))return null;
    if(posix.normalize(decoded)!==decoded)return null;
    return decoded;
  }catch{return null;}
}

/** Classification is performed once per request object and reused by every
 * nested server. Authentication, Host/Origin and active License checks remain
 * outside this admission result. Unknown routes always keep the durable gate. */
export function classifyCloudRequest(request:Pick<IncomingMessage,'method'|'url'>,catalog:FrozenStaticAssetCatalog=dashboardStaticAssets):CloudRequestAdmission{
  const known=cache.get(request as object);if(known?.catalog===catalog)return known.result;
  let result:CloudRequestAdmission=persistent;
  if((request.method??'GET').toUpperCase()==='GET'){
    const path=staticPath(request.url??'/');
    const asset=path&&path!=='/index.html'?catalog.get(path):undefined;
    if(path&&asset)result=Object.freeze({kind:'STATIC',path,asset});
    else{
      const advisory=(request.url??'').match(/^\/api\/advisory-sessions\/([^/?#]+)$/i);
      if(advisory?.[1]&&strictUuid(advisory[1]))result=Object.freeze({kind:'READ_ONLY',queryId:'ADVISORY_SESSION_VIEW'});
    }
  }
  cache.set(request as object,{catalog,result});
  return result;
}

export function strictUuid(value:string):boolean{return StrictUuid.test(value);}
