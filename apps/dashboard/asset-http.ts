import type {IncomingMessage,ServerResponse} from 'node:http';
import {randomUUID} from 'node:crypto';
import type {AssetService} from '../../core/assets/asset-service.js';
import {assetErrorDetail} from '../../core/assets/asset-errors.js';
import {assetErrorText} from './public/asset-errors.js';
import type {AdsAssetSelectionService} from '../../core/assets/ads-asset-selection.service.js';
export function assetHttp(service:AssetService,adsSelection?:AdsAssetSelectionService,ownerAuthorized?:(request:IncomingMessage)=>boolean){
 const token=randomUUID(),authorized=(req:IncomingMessage)=>ownerAuthorized?ownerAuthorized(req):(req.headers.cookie?.split(';').some(v=>v.trim()===`asset_session=${token}`)??false);
 const json=(res:ServerResponse,status:number,data:unknown)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
 return{authorized,async handle(req:IncomingMessage,res:ServerResponse,url:URL){if(!url.pathname.startsWith('/api/assets'))return false;
  try{
   if(url.pathname==='/api/assets/session'&&req.method==='GET'){
    if(ownerAuthorized?!ownerAuthorized(req):(!['localhost','127.0.0.1'].includes((req.headers.host??'').split(':')[0]!)||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'')||req.headers['sec-fetch-site']==='cross-site')){json(res,403,{error:'Protected owner access only.'});return true;}
    if(!ownerAuthorized)res.setHeader('set-cookie',`asset_session=${token}; HttpOnly; SameSite=Strict; Path=/`);json(res,200,{access:ownerAuthorized?'PRODUCTION_OWNER':'LOCAL_PROTECTED'});return true;
   }
   if(!authorized(req)){json(res,401,{error:'Protected asset access required.'});return true;}
   if(url.pathname==='/api/assets'&&req.method==='GET'){json(res,200,await service.list(url.searchParams.get('history')==='true'));return true;}
   if(url.pathname==='/api/assets'&&req.method==='POST'){const value=req.headers['x-asset-metadata'];if(typeof value!=='string'||value.length>12000)throw new Error();json(res,201,await service.upload(JSON.parse(value.startsWith('b64:')?Buffer.from(value.slice(4),'base64').toString('utf8'):decodeURIComponent(value)),String(req.headers['content-type']??'').split(';')[0]!,req));return true;}
   const match=url.pathname.match(/^\/api\/assets\/([0-9a-f-]{36})(?:\/(file|review|archive|restore|reference|campaign|ads-selection|use-for-campaign|prepare-ads))?$/i);if(!match)throw new Error();const id=match[1]!,action=match[2],asset=await service.detail(id);
   if(req.method==='POST'&&adsSelection&&['campaign','ads-selection','use-for-campaign','prepare-ads'].includes(action??'')){
    let text='';for await(const chunk of req){text+=String(chunk);if(text.length>4000)throw new Error();}
    const value=JSON.parse(text);json(res,200,action==='campaign'?await adsSelection.linkCampaign(id,value):action==='use-for-campaign'?await adsSelection.useForCampaign(id,value):action==='prepare-ads'?await adsSelection.prepareAds(id,value):await adsSelection.select(id,value));return true;
   }
   if(req.method==='GET'&&action==='file'){
    if(asset.status==='ARCHIVED'&&url.searchParams.get('audit')!=='true'){json(res,404,{error:'Archived asset; controlled audit access required.'});return true;}
    const {byteSize}=await service.storage.metadata(asset.objectKey);let start=0,end=byteSize-1,status=200;
    if(req.headers.range){const m=req.headers.range.match(/^bytes=(\d+)-(\d*)$/);if(!m||Number(m[1])>=byteSize){res.writeHead(416,{'content-range':`bytes */${byteSize}`});res.end();return true;}start=Number(m[1]);end=m[2]?Math.min(Number(m[2]),end):end;if(end<start)throw new Error();status=206;res.setHeader('content-range',`bytes ${start}-${end}/${byteSize}`);}
    res.writeHead(status,{'content-type':asset.mediaType,'content-length':end-start+1,'accept-ranges':'bytes','cache-control':'private,no-store','x-content-type-options':'nosniff','content-disposition':`${url.searchParams.has('download')?'attachment':'inline'}; filename*=UTF-8''${encodeURIComponent(asset.filename)}`});
    for await(const chunk of service.storage.retrieve(asset.objectKey,{start,end})){if(!res.write(chunk))await new Promise<void>(resolve=>res.once('drain',resolve));}res.end();return true;
   }
   if(req.method==='GET'){json(res,200,action==='reference'?await service.approvedReference(id):asset);return true;}
   if(req.method==='POST'&&action==='review'){json(res,200,await service.submit(id));return true;}
   if(req.method==='POST'&&action==='archive'){await service.archive(id);json(res,200,{archived:true});return true;}
   if(req.method==='POST'&&action==='restore'){json(res,200,await service.restore(id));return true;}throw new Error();
  }catch(error){const detail=assetErrorDetail(error,String(req.headers['content-type']??'').split(';')[0]!);console.warn(JSON.stringify({event:'ASSET_REQUEST_FAILED',at:new Date().toISOString(),...detail}));if(!res.headersSent)json(res,400,{error:assetErrorText(detail.code,'en'),code:detail.code,messages:{zh:assetErrorText(detail.code,'zh'),en:assetErrorText(detail.code,'en')},...(ownerAuthorized?{}:{developerDetail:detail})});else res.destroy();return true;}
 }};
}
