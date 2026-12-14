import type {IncomingMessage,ServerResponse} from 'node:http';
import {z,ZodError} from 'zod';
import type {StudentWhatsAppInstallation} from '../../integrations/whatsapp-cloud/student-installation.js';
/** Must be called inside the existing licensed/fenced Dashboard request scope. */
export function studentWhatsAppInstallationHttp(host:StudentWhatsAppInstallation|undefined,owner:(request:IncomingMessage)=>boolean){return async(req:IncomingMessage,res:ServerResponse,url:URL)=>{
 if(url.pathname!=='/api/sales-channel/installation')return false;
 const json=(status:number,body:unknown)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
 if(!owner(req)){json(403,{code:'OPERATOR_FORBIDDEN'});return true;}
 if(!host){json(409,{code:'STUDENT_WHATSAPP_HOST_NOT_AVAILABLE'});return true;}
 try{
  if(req.method==='GET'){json(200,await host.status());return true;}
  if(!['POST','DELETE'].includes(req.method??'')){json(405,{code:'METHOD_NOT_ALLOWED'});return true;}
  const origin=req.headers.origin;if(!origin||new URL(origin).host!==req.headers.host||req.headers['sec-fetch-site']==='cross-site'){json(403,{code:'CROSS_ORIGIN_REJECTED'});return true;}
  let body='',bytes=0;for await(const chunk of req){bytes+=Buffer.byteLength(chunk);if(bytes>4096){json(413,{code:'REQUEST_TOO_LARGE'});return true;}body+=String(chunk);}
  const value:unknown=JSON.parse(body);
  json(200,req.method==='DELETE'?await host.disable(z.object({expectedRevision:z.number().int().positive()}).strict().parse(value).expectedRevision):await host.configure(value));
 }catch(e){const invalid=e instanceof ZodError||e instanceof SyntaxError;const code=invalid?'INVALID_REQUEST':e instanceof Error&&/^[A-Z_]+$/.test(e.message)?e.message:'STUDENT_WHATSAPP_CONFIGURATION_REJECTED';json(invalid?400:409,{code});}
 return true;
};}
