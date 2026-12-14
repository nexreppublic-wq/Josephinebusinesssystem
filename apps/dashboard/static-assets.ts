import {createHash} from 'node:crypto';
import {closeSync,constants,existsSync,fstatSync,lstatSync,openSync,readFileSync,realpathSync} from 'node:fs';
import {dirname,extname,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

export interface FrozenStaticAsset {
  readonly path:string;
  readonly bytes:Buffer;
  readonly contentType:string;
  readonly sha256:string;
}

export interface StaticAssetManifest {
  schemaVersion:'1.0.0';
  root:'apps/dashboard/public';
  files:readonly {path:string;bytes:number;sha256:string}[];
}

const mimeTypes:Readonly<Record<string,string>>=Object.freeze({
  '.css':'text/css; charset=utf-8','.gif':'image/gif','.html':'text/html; charset=utf-8',
  '.ico':'image/x-icon','.jpeg':'image/jpeg','.jpg':'image/jpeg','.js':'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8','.otf':'font/otf','.png':'image/png','.svg':'image/svg+xml',
  '.ttf':'font/ttf','.webp':'image/webp','.woff':'font/woff','.woff2':'font/woff2',
});

function within(root:string,value:string){return value===root||value.startsWith(root+sep);}

function assertAncestorsNotLinked(root:string,file:string){
  for(let cursor=file;within(root,cursor);cursor=dirname(cursor)){
    const stat=lstatSync(cursor);
    if(stat.isSymbolicLink())throw new Error('STATIC_ASSET_LINK_REJECTED');
    if(cursor===root)break;
  }
}

export class FrozenStaticAssetCatalog {
  readonly #assets:ReadonlyMap<string,FrozenStaticAsset>;
  constructor(root:string,manifest:StaticAssetManifest,afterOpen?:(path:string)=>void){
    if(manifest.schemaVersion!=='1.0.0'||manifest.root!=='apps/dashboard/public'||!Array.isArray(manifest.files))throw new Error('STATIC_MANIFEST_INVALID');
    const rootInput=resolve(root),rootStat=lstatSync(rootInput);
    if(!rootStat.isDirectory()||rootStat.isSymbolicLink())throw new Error('STATIC_ASSET_ROOT_INVALID');
    const rootReal=realpathSync(rootInput),assets=new Map<string,FrozenStaticAsset>();
    for(const entry of manifest.files){
      if(!/^\/[A-Za-z0-9_.@/-]+$/.test(entry.path)||entry.path.includes('//')||entry.path.split('/').some((part:string)=>part==='..'||part==='.'||part.startsWith('.'))||
        !Number.isSafeInteger(entry.bytes)||entry.bytes<0||!/^[a-f0-9]{64}$/.test(entry.sha256)||assets.has(entry.path))throw new Error('STATIC_MANIFEST_INVALID');
      const file=resolve(rootReal,entry.path.slice(1));
      if(!within(rootReal,file))throw new Error('STATIC_ASSET_ROOT_ESCAPE');
      assertAncestorsNotLinked(rootReal,file);
      const noFollow=typeof constants.O_NOFOLLOW==='number'?constants.O_NOFOLLOW:0;
      const descriptor=openSync(file,constants.O_RDONLY|noFollow);
      try{
        afterOpen?.(entry.path);
        const stat=fstatSync(descriptor);
        if(!stat.isFile()||stat.size!==entry.bytes)throw new Error('STATIC_ASSET_MANIFEST_MISMATCH');
        const procPath=`/proc/self/fd/${descriptor}`;
        if(existsSync(procPath)&&!within(rootReal,realpathSync(procPath)))throw new Error('STATIC_ASSET_ROOT_ESCAPE');
        const bytes=readFileSync(descriptor);
        if(createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw new Error('STATIC_ASSET_MANIFEST_MISMATCH');
        assets.set(entry.path,Object.freeze({path:entry.path,bytes,sha256:entry.sha256,contentType:mimeTypes[extname(entry.path).toLowerCase()]??'application/octet-stream'}));
      }finally{closeSync(descriptor);}
    }
    this.#assets=assets;
  }
  get(path:string){return this.#assets.get(path);}
  get size(){return this.#assets.size;}
}

const manifestPath=fileURLToPath(new URL('./static-assets.manifest.json',import.meta.url));
const manifest=JSON.parse(readFileSync(manifestPath,'utf8')) as StaticAssetManifest;
export const dashboardStaticAssets=new FrozenStaticAssetCatalog(fileURLToPath(new URL('./public/',import.meta.url)),manifest);

