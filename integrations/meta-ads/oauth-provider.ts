import {z} from 'zod';
import type {MetaAuthorizationConfig} from './authorization-config.js';
import {MetaAccountChoiceSchema,MetaAuthorizationError,type MetaAuthorizationPort} from './authorization-contract.js';
import {assertNoSecrets} from '../../core/agent-runtime/secret-guard.js';
/** Prepared protocol adapter; all network is blocked unless a trusted caller
 * explicitly supplies approval. NEVER wired/armed in this phase's Dashboard.
 * OAuth exchange POST is authorization, not Meta advertising WRITE. */
export class MetaOAuthProvider implements MetaAuthorizationPort {
 readonly evidenceKind='REAL' as const;
 #config:MetaAuthorizationConfig;
 constructor(config:MetaAuthorizationConfig,private readonly fetchTransport:typeof fetch,private readonly networkApproved=false){this.#config=config;}
 async #request(path:string,init:RequestInit,query:Record<string,string>={}){
  if(!this.networkApproved)throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');
  const url=new URL(`https://graph.facebook.com/${this.#config.graphVersion}/${path}`);for(const [key,value]of Object.entries(query))url.searchParams.set(key,value);
  try{const response=await this.fetchTransport(url,{...init,redirect:'error',signal:AbortSignal.timeout(15_000)}),body=await response.json() as Record<string,unknown>;
   if(!response.ok||body.error)throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');return body;
  }catch{throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');}
 }
 async exchangeCode(code:string){
  const body=await this.#request('oauth/access_token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:this.#config.appId,client_secret:this.#config.appSecret,redirect_uri:this.#config.redirectUri,code}).toString()});
  const value=z.object({access_token:z.string().min(1),expires_in:z.number().positive().optional()}).passthrough().parse(body);
  return {token:value.access_token,expiresAt:value.expires_in?new Date(Date.now()+value.expires_in*1000).toISOString():null};
 }
 async #collection(path:string,token:string,fields:string){
  const rows:Record<string,unknown>[]=[],cursors=new Set<string>();let after='';
  for(let page=0;page<5;page++){
   const body=await this.#request(path,{method:'GET',headers:{Authorization:`Bearer ${token}`}},{fields,limit:'100',...(after?{after}:{})});assertNoSecrets(body,'Meta OAuth discovery',[token,this.#config.appSecret]);
   if(!Array.isArray(body.data))throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');rows.push(...body.data as Record<string,unknown>[]);
   const paging=body.paging as {next?:unknown;cursors?:{after?:unknown}}|undefined;if(!paging?.next)return rows;
   if(typeof paging.cursors?.after!=='string'||paging.cursors.after.length>1000||cursors.has(paging.cursors.after))throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');after=paging.cursors.after;cursors.add(after);
  }throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');
 }
 async permissions(token:string){return (await this.#collection('me/permissions',token,'permission,status')).filter(r=>r.status==='granted'&&r.permission==='ads_read').map(r=>String(r.permission));}
 #account(row:Record<string,unknown>){const business=row.business as Record<string,unknown>|undefined;return MetaAccountChoiceSchema.parse({id:typeof row.id==='string'?row.id.replace(/^act_/,''):row.id,name:row.name,businessId:business?.id??null,businessName:business?.name??null});}
 async discoverAccounts(token:string){return (await this.#collection('me/adaccounts',token,'id,name,business{id,name}')).map(r=>this.#account(r));}
 async verifyAccount(token:string,accountId:string){if(!/^\d{1,40}$/.test(accountId))throw new MetaAuthorizationError('ACCOUNT_SELECTION_INVALID');const raw=await this.#request(`act_${accountId}`,{method:'GET',headers:{Authorization:`Bearer ${token}`}},{fields:'id,name,business{id,name}'});assertNoSecrets(raw,'Meta OAuth verification',[token,this.#config.appSecret]);return this.#account(raw);}
 toJSON(){return {boundary:'META_OAUTH_PROVIDER',networkApproved:this.networkApproved};}
}
