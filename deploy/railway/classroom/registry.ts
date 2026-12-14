import {readFile,readdir,lstat,realpath} from 'node:fs/promises';import {resolve,join,sep} from 'node:path';
import {ClassroomError} from './booking.js';
export interface EmployeeDefinition {format:1;id:string;displayName:string;role:string;brainProfile:'marketing'|'brand'|'ads'|'sales';brainModules:string[];tools:'booking.read'[];maxOutputTokens:number;maxTaskCostUSD:number}
export interface ExtensionDefinition {format:1;id:string;displayName:string;api:string;pages:string[];capabilities:('booking.read'|'booking.write')[];employees:string[]}
export interface RegisteredExtension {definition:ExtensionDefinition;directory:string;employees:EmployeeDefinition[];core?:true}
const slug=/^[a-z][a-z0-9-]{0,47}$/;
const reserved=new Set(['auth','license','session','employees','marketing-manager','brand-ambassador','ads-specialist','sales-consultant','system','owner']);
function fields(v:unknown,keys:string[]){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join()!==keys.sort().join())throw new ClassroomError('EXTENSION_MANIFEST_INVALID');return v as Record<string,unknown>;}
function list(v:unknown,allowed:readonly string[],maximum=16):string[]{if(!Array.isArray(v)||v.length>maximum||new Set(v).size!==v.length||v.some(x=>typeof x!=='string'||!allowed.includes(x)))throw new ClassroomError('EXTENSION_CAPABILITY_REJECTED');return v as string[];}
function text(v:unknown,max:number){if(typeof v!=='string'||!v.trim()||v.length>max)throw new ClassroomError('EXTENSION_MANIFEST_INVALID');return v;}
export function employeeDefinition(value:unknown):EmployeeDefinition{
 const v=fields(value,['format','id','displayName','role','brainProfile','brainModules','tools','maxOutputTokens','maxTaskCostUSD']);
 if(v.format!==1||typeof v.id!=='string'||!slug.test(v.id)||reserved.has(v.id)||!['marketing','brand','ads','sales'].includes(String(v.brainProfile)))throw new ClassroomError('EXTENSION_EMPLOYEE_INVALID');
 const modules=list(v.brainModules,['foundation','products','operations','faq']);
 const tools=list(v.tools,['booking.read']);
 if(!Number.isInteger(v.maxOutputTokens)||Number(v.maxOutputTokens)<256||Number(v.maxOutputTokens)>1600||typeof v.maxTaskCostUSD!=='number'||!Number.isFinite(v.maxTaskCostUSD)||v.maxTaskCostUSD<=0||v.maxTaskCostUSD>0.05)throw new ClassroomError('EXTENSION_EMPLOYEE_BUDGET_INVALID');
 return{format:1,id:v.id,displayName:text(v.displayName,100),role:text(v.role,3000),brainProfile:v.brainProfile as EmployeeDefinition['brainProfile'],brainModules:modules,tools:tools as EmployeeDefinition['tools'],maxOutputTokens:Number(v.maxOutputTokens),maxTaskCostUSD:v.maxTaskCostUSD};
}
export async function extensionFile(directory:string,relative:string,maximum=262144){
 if(!/^(?:pages|api|employees)\/[A-Za-z0-9_/-]+\.(?:ts|js|css|html|svg|json|md)$/.test(relative)||relative.split('/').some(v=>!v||v==='.'||v==='..'))throw new ClassroomError('EXTENSION_PATH_REJECTED');
 const root=await realpath(directory),file=resolve(directory,relative);if(!file.startsWith(root+sep))throw new ClassroomError('EXTENSION_PATH_REJECTED');
 let cursor=directory;for(const part of relative.split('/')){cursor=join(cursor,part);const s=await lstat(cursor);if(s.isSymbolicLink()||s.isFile()&&s.nlink!==1)throw new ClassroomError('EXTENSION_LINK_REJECTED');}
 const s=await lstat(file);if(!s.isFile()||s.size>maximum||await realpath(file)!==file)throw new ClassroomError('EXTENSION_FILE_INVALID');return file;
}
async function manifest(directory:string){const file=join(directory,'extension.json'),s=await lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16384)throw new ClassroomError('EXTENSION_MANIFEST_INVALID');try{return JSON.parse(await readFile(file,'utf8')) as unknown;}catch{throw new ClassroomError('EXTENSION_MANIFEST_INVALID');}}
async function jsonFile(file:string){try{return JSON.parse(await readFile(file,'utf8')) as unknown;}catch{throw new ClassroomError('EXTENSION_EMPLOYEE_INVALID');}}

/** One extension that was not loaded. `id` is null when the problem has no valid extension name. Only fixed codes, no file contents. */
export interface DisabledExtension {id:string|null;code:string}
export interface ExtensionReport {extensions:RegisteredExtension[];disabled:DisabledExtension[]}
export const EXTENSION_LIMIT=16;
const problemCode=(error:unknown)=>error instanceof ClassroomError?error.code:typeof (error as {code?:unknown})?.code==='string'&&/^[A-Z][A-Z0-9_]{1,40}$/.test((error as {code:string}).code)?(error as {code:string}).code:'EXTENSION_LOAD_FAILED';
const safeName=(name:string)=>slug.test(name)?name:null;

async function registerOne(base:string,name:string,employeeIds:ReadonlySet<string>):Promise<RegisteredExtension>{
 const directory=join(base,name);if(await realpath(directory)!==directory)throw new ClassroomError('EXTENSION_LINK_REJECTED');const v=fields(await manifest(directory),['format','id','displayName','api','pages','capabilities','employees']);
 if(v.format!==1||v.id!==name||typeof v.api!=='string'||!/^api\/[A-Za-z0-9_/-]+\.(?:ts|js)$/.test(v.api)||!Array.isArray(v.pages)||v.pages.length>32||!Array.isArray(v.employees)||v.employees.length>8)throw new ClassroomError('EXTENSION_MANIFEST_INVALID');
 const pages=v.pages as string[],employees=v.employees as string[];if(new Set(pages).size!==pages.length||new Set(employees).size!==employees.length)throw new ClassroomError('EXTENSION_DUPLICATE_FILE');
 await extensionFile(directory,v.api);for(const p of pages){if(typeof p!=='string'||!/^pages\/.+\.(?:html|css|js|svg)$/.test(p))throw new ClassroomError('EXTENSION_PATH_REJECTED');await extensionFile(directory,p);}
 const definitions:EmployeeDefinition[]=[],own=new Set<string>();for(const p of employees){if(typeof p!=='string'||!/^employees\/[a-z0-9-]+\.json$/.test(p))throw new ClassroomError('EXTENSION_PATH_REJECTED');const d=employeeDefinition(await jsonFile(await extensionFile(directory,p,16384)));if(employeeIds.has(d.id)||own.has(d.id))throw new ClassroomError('EXTENSION_EMPLOYEE_ID_CONFLICT');own.add(d.id);definitions.push(d);}
 return{directory,definition:{format:1,id:name,displayName:text(v.displayName,100),api:v.api,pages,capabilities:list(v.capabilities,['booking.read','booking.write']) as ExtensionDefinition['capabilities'],employees},employees:definitions};
}

/**
 * Every extension is checked on its own: a broken one is listed in `disabled` with its fixed
 * code and the others still load, so one mistake never stops the whole system. Folders are
 * read in name order, so which one wins an employee-id conflict or the 16-extension limit is stable.
 */
export async function loadExtensionReport(root:string):Promise<ExtensionReport>{
 const base=resolve(root,'extensions');let baseStat;
 try{baseStat=await lstat(base);}catch{return{extensions:[],disabled:[]};}
 if(!baseStat.isDirectory()||baseStat.isSymbolicLink()||await realpath(base)!==base)return{extensions:[],disabled:[{id:null,code:'EXTENSION_ROOT_INVALID'}]};
 const extensions:RegisteredExtension[]=[],disabled:DisabledExtension[]=[],employeeIds=new Set<string>();
 const entries=(await readdir(base,{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 for(const entry of entries){
  if(entry.isFile()){if(!['README.md','sdk.d.ts'].includes(entry.name))disabled.push({id:null,code:'EXTENSION_ROOT_FILE_REJECTED'});continue;}
  if(!entry.isDirectory()||!slug.test(entry.name)||reserved.has(entry.name)){disabled.push({id:entry.isDirectory()&&!reserved.has(entry.name)?safeName(entry.name):null,code:'EXTENSION_MODULE_INVALID'});continue;}
  if(extensions.length>=EXTENSION_LIMIT){disabled.push({id:entry.name,code:'EXTENSION_LIMIT_REACHED'});continue;}
  try{const registered=await registerOne(base,entry.name,employeeIds);for(const employee of registered.employees)employeeIds.add(employee.id);extensions.push(registered);}
  catch(error){disabled.push({id:entry.name,code:problemCode(error)});}
 }
 return{extensions,disabled};
}

/**
 * The Core's own booking assistant definition. Startup needs it even when the student removed or
 * broke extensions/booking; the assistant route then answers BOOKING_ASSISTANT_UNAVAILABLE.
 */
export const CORE_BOOKING_ASSISTANT:EmployeeDefinition=Object.freeze({format:1,id:'booking-assistant',displayName:'预约助理',
 role:'回答预约相关问题、查询时间安排并提出建议；不替负责人确认、修改或取消预约。',brainProfile:'sales',
 brainModules:['foundation','products','operations','faq'],tools:['booking.read'],maxOutputTokens:1200,maxTaskCostUSD:0.05}) as EmployeeDefinition;

/**
 * Loaded extensions for the startup path. Never throws for a broken extension. When no loaded
 * extension provides `booking-assistant`, a Core-only entry (`core: true`, no files, no API or
 * pages) carries the Core definition so startup does not depend on extensions/booking.
 */
export async function loadExtensionRegistry(root:string):Promise<RegisteredExtension[]>{
 const {extensions}=await loadExtensionReport(root);
 if(extensions.some(entry=>entry.employees.some(employee=>employee.id==='booking-assistant')))return extensions;
 return[...extensions,{core:true,directory:'',definition:{format:1,id:'core-booking-assistant',displayName:CORE_BOOKING_ASSISTANT.displayName,api:'',pages:[],capabilities:[],employees:[]},employees:[CORE_BOOKING_ASSISTANT]}];
}
