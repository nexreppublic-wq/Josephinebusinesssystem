import {readFile} from 'node:fs/promises';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {basename, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {BookingPort, ExtensionApi, ExtensionResponse} from './contracts.js';
import {ClassroomError} from './booking.js';
import {extensionFile, loadExtensionReport, type DisabledExtension, type RegisteredExtension} from './registry.js';
import type {BookingAssistantRuntime} from './employee-runtime.js';

type OperationScope = {run<T>(work: () => Promise<T>): Promise<T>};
const media: Record<string,string> = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml'};
const extensionOf = (file:string) => file.slice(file.lastIndexOf('.'));
function send(response:ServerResponse,status:number,body:unknown,type='application/json; charset=utf-8'){
  response.writeHead(status,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff'});
  response.end(type.startsWith('application/json')?JSON.stringify(body):body as string|Buffer);
}
async function body(request:IncomingMessage){
  if(request.headers['content-type']!=='application/json')throw new ClassroomError('CLOUD_JSON_REQUIRED',415);
  const chunks:Buffer[]=[];let size=0;for await(const chunk of request){size+=chunk.length;if(size>32_768)throw new ClassroomError('REQUEST_TOO_LARGE',413);chunks.push(Buffer.from(chunk));}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}') as unknown;}catch{throw new ClassroomError('CLOUD_JSON_REQUIRED',400);}
}

/**
 * How long an extension's API module may keep its asynchronous load (top-level await) pending before it is
 * disabled. A synchronous loop or CPU-heavy work at the module's top level never yields, so this timer cannot
 * fire: such a module stalls the whole system until the extension folder is removed and the app redeployed.
 */
export const EXTENSION_API_LOAD_TIMEOUT_MS=5000;
async function loadApi(entry:RegisteredExtension,timeoutMs:number):Promise<ExtensionApi>{
  const file=await extensionFile(entry.directory,entry.definition.api);let timer:NodeJS.Timeout|undefined;
  const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new ClassroomError('EXTENSION_API_LOAD_TIMEOUT')),timeoutMs);});
  try{
    const loaded=await Promise.race([import(pathToFileURL(file).href+'?extension-host=1') as Promise<Partial<ExtensionApi>>,timeout]).catch(error=>{throw error instanceof ClassroomError?error:new ClassroomError('EXTENSION_API_LOAD_FAILED');});
    if(typeof loaded.handle!=='function')throw new ClassroomError('EXTENSION_API_INVALID');
    return{handle:loaded.handle};
  }finally{clearTimeout(timer);}
}

/**
 * Cloud-only adapter for student extensions. This is NOT a sandbox: extension modules run in this same Node
 * process with its full permissions (environment variables and keys, files, network). The context only hands
 * them the booking port; nothing stops a module from reaching further, so only install extensions you trust.
 * Only these load-time problems are isolated: a broken manifest, a missing file, or an API module that throws,
 * has no handle, or keeps an asynchronous load pending for more than 5 s is DISABLED with its fixed code and the
 * others keep running. A synchronous loop or CPU-heavy initialisation at the module's top level, and a handler
 * that blocks or runs long, stall the whole system and cannot be stopped automatically; the fix is to remove
 * the extension folder (or move it out of extensions/) and redeploy.
 */
export class ClassroomExtensionHost {
  private constructor(readonly registered:ReadonlyMap<string,RegisteredExtension>,readonly apis:ReadonlyMap<string,ExtensionApi>,readonly disabled:readonly DisabledExtension[],readonly booking:BookingPort,readonly scope:OperationScope,readonly assistant?:BookingAssistantRuntime){}
  static async open(appRoot:string,booking:BookingPort,scope:OperationScope,assistant?:BookingAssistantRuntime,timeoutMs=EXTENSION_API_LOAD_TIMEOUT_MS){
    const report=await loadExtensionReport(appRoot),apis=new Map<string,ExtensionApi>(),loaded:RegisteredExtension[]=[],disabled=[...report.disabled];
    for(const entry of report.extensions){
      try{apis.set(entry.definition.id,await loadApi(entry,timeoutMs));loaded.push(entry);}
      catch(error){disabled.push({id:entry.definition.id,code:error instanceof ClassroomError?error.code:'EXTENSION_API_LOAD_FAILED'});}
    }
    return new ClassroomExtensionHost(new Map(loaded.map(entry=>[entry.definition.id,entry])),apis,disabled,booking,scope,assistant);
  }
  /** What the Owner sees in the dashboard's extension area: names and fixed codes only. */
  list(){
    return{extensions:[...this.registered.values()].map(entry=>({id:entry.definition.id,displayName:entry.definition.displayName,status:'ACTIVE' as const,
      page:entry.definition.pages.some(value=>basename(value)==='index.html')?`/extensions/${entry.definition.id}/`:null,employees:entry.employees.map(employee=>employee.id)})),
      disabled:this.disabled.map(item=>({id:item.id,status:'DISABLED' as const,code:item.code}))};
  }
  private bookingAssistantActive(){return Boolean(this.assistant)&&Boolean(this.registered.get('booking')?.employees.some(employee=>employee.id==='booking-assistant'));}
  private context(id:string){
    const capabilities=new Set(this.registered.get(id)?.definition.capabilities??[]),denied=async()=>{throw new ClassroomError('EXTENSION_CAPABILITY_REJECTED',403);};
    return{booking:{list:capabilities.has('booking.read')?()=>this.booking.list():denied,get:capabilities.has('booking.read')?(value:string)=>this.booking.get(value):denied,create:capabilities.has('booking.write')?(value:unknown)=>this.booking.create(value):denied,update:capabilities.has('booking.write')?(id:string,value:unknown)=>this.booking.update(id,value):denied,cancel:capabilities.has('booking.write')?(id:string,value:unknown)=>this.booking.cancel(id,value):denied}};
  }
  async handle(request:IncomingMessage,response:ServerResponse):Promise<boolean>{
    const pathname=new URL(request.url??'/','http://local').pathname;
    const page=pathname.match(/^\/extensions\/([a-z][a-z0-9-]{0,47})(?:\/([^/]+))?\/?$/);
    if(page){
      if(request.method!=='GET'){send(response,405,{code:'METHOD_NOT_ALLOWED'});return true;}
      const entry=this.registered.get(page[1]!);if(!entry){send(response,404,{code:'NOT_FOUND'});return true;}
      const requested=page[2]??'index.html',relative=entry.definition.pages.find(value=>basename(value)===requested);
      if(!relative){send(response,404,{code:'NOT_FOUND'});return true;}const file=await extensionFile(entry.directory,relative);send(response,200,await readFile(file),media[extensionOf(file)]??'application/octet-stream');return true;
    }
    if(pathname==='/api/extensions'||pathname==='/api/extensions/'){
      if(request.method!=='GET'){send(response,405,{code:'METHOD_NOT_ALLOWED'});return true;}
      send(response,200,this.list());return true;
    }
    const api=pathname.match(/^\/api\/extensions\/([a-z][a-z0-9-]{0,47})(\/.*)?$/);if(!api)return false;
    if(api[1]==='booking'&&api[2]==='/assistant'){
      const active=this.bookingAssistantActive();
      if(request.method!=='POST'||!active){send(response,active?405:503,{code:active?'METHOD_NOT_ALLOWED':'BOOKING_ASSISTANT_UNAVAILABLE'});return true;}
      try{const value=await body(request);send(response,200,await this.scope.run(()=>this.assistant!.recommend(value)));}catch(error){const status=error instanceof ClassroomError?error.status:503,code=error instanceof ClassroomError?error.code:'EXTENSION_REQUEST_FAILED';send(response,status,{code});}return true;
    }
    const handler=this.apis.get(api[1]!);if(!handler){send(response,404,{code:'NOT_FOUND'});return true;}
    try{
      const requestBody=['POST','PUT','PATCH'].includes(request.method??'')?await body(request):{};
      const result:ExtensionResponse=await this.scope.run(()=>handler.handle({method:request.method??'GET',path:api[2]??'/',body:requestBody},this.context(api[1]!)));
      send(response,result.status,result.body);return true;
    }catch(error){const status=error instanceof ClassroomError?error.status:503,code=error instanceof ClassroomError?error.code:'EXTENSION_REQUEST_FAILED';send(response,status,{code});return true;}
  }
}
