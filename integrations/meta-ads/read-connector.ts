import {MetaBoundaryError} from './errors.js';
import type {MetaSecretStore} from './credentials.js';
import {MetaIdSchema,MetaRangeSchema,type WorkspaceMetaConnection} from '../../schemas/meta/v1/meta.schema.js';
import {assertNoSecrets} from '../../core/agent-runtime/secret-guard.js';

// Selected READ operation definitions adapted from canonical Ads connector.
const GRAPH_ORIGIN='https://graph.facebook.com';
const operations={account:{path:'',fields:'id,name,currency,timezone_name,account_status'},campaigns:{path:'/campaigns',fields:'id,name,objective,status,effective_status,created_time,updated_time'},adsets:{path:'/adsets',fields:'id,name,campaign_id,status,effective_status'},ads:{path:'/ads',fields:'id,name,campaign_id,adset_id,status,effective_status,creative{id}'},insights:{path:'/insights',fields:'account_id,campaign_id,adset_id,ad_id,date_start,date_stop,spend,impressions,reach,clicks,ctr,cpm,cpc,actions,cost_per_action_type'}} as const;
export type MetaReadOperation=keyof typeof operations;
export type RawMetaRow=Record<string,unknown>;
export type MetaReadStats={operation:MetaReadOperation;pages:number;rows:number;bounded:boolean};
export type MetaReadPort={evidenceKind:'REAL'|'MOCK';read(connection:WorkspaceMetaConnection,operation:MetaReadOperation,range?:{since:string;until:string},level?:'account'|'campaign'|'adset'|'ad'):Promise<RawMetaRow[]>;stats?():MetaReadStats[]};
function validateRead(c:WorkspaceMetaConnection,operation:MetaReadOperation,range?:{since:string;until:string},level:'account'|'campaign'|'adset'|'ad'='account'){
 if(!Object.hasOwn(operations,operation)||!/^v\d+\.\d+$/.test(c.graphVersion))throw new MetaBoundaryError('INVALID_INPUT');
 MetaIdSchema.parse(c.adAccountId);if(operation==='insights'){MetaRangeSchema.parse(range);if(!['account','campaign','adset','ad'].includes(level))throw new MetaBoundaryError('INVALID_INPUT');}
 if(!c.credentialReference)throw new MetaBoundaryError('NOT_CONNECTED');
}
async function boundedRead(c:WorkspaceMetaConnection,operation:MetaReadOperation,range:{since:string;until:string}|undefined,level:'account'|'campaign'|'adset'|'ad',secrets:MetaSecretStore,transport:typeof fetch,maxPages:number,onStats:(stats:MetaReadStats)=>void){
 validateRead(c,operation,range,level);
 return secrets.withToken({workspaceId:c.workspaceId,connectionId:c.connectionId,referenceId:c.credentialReference!},async token=>{
  const result:RawMetaRow[]=[],seen=new Set<string>();let after:string|undefined;let pages=0;
  try{for(let page=0;page<maxPages;page++){
   const url=new URL(`${GRAPH_ORIGIN}/${c.graphVersion}/act_${c.adAccountId}${operations[operation].path}`);
   url.searchParams.set('fields',operations[operation].fields);url.searchParams.set('limit','100');
   if(operation==='insights'){url.searchParams.set('time_range',JSON.stringify(range));url.searchParams.set('level',level);}
   if(after)url.searchParams.set('after',after);
   const response=await transport(url,{method:'GET',headers:{Authorization:`Bearer ${token}`,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15_000)});pages++;
   const body=await response.json() as {error?:{code?:number};data?:RawMetaRow[];paging?:{next?:unknown;cursors?:{after?:unknown}}};
   if(!response.ok||body.error){const code=Number(body.error?.code);throw new MetaBoundaryError(code===190?'EXPIRED':code===10||code===200||response.status===403?'PERMISSION_LIMITED':code===100?'ACCOUNT_INACCESSIBLE':'READ_FAILED');}
   assertNoSecrets(body,'Meta response',[token]);
   if(operation==='account'){if(!body||typeof body!=='object'||Array.isArray(body))throw new MetaBoundaryError('READ_FAILED');onStats({operation,pages,rows:1,bounded:true});return [body as RawMetaRow];}
   if(!Array.isArray(body.data)||body.data.some(r=>!r||typeof r!=='object'||Array.isArray(r)))throw new MetaBoundaryError('READ_FAILED');
   result.push(...body.data);
   if(!body.paging?.next){onStats({operation,pages,rows:result.length,bounded:true});return result;}
   const cursor=body.paging.cursors?.after;if(typeof cursor!=='string'||cursor.length>1000||seen.has(cursor))throw new MetaBoundaryError('READ_FAILED');
   seen.add(cursor);after=cursor;
  }throw new MetaBoundaryError('READ_FAILED');}catch(error){if(error instanceof MetaBoundaryError)throw error;throw new MetaBoundaryError('READ_FAILED');}
 });
}
/** Foundation is offline-only. This constructor requires injected transport;
 * production global fetch is intentionally not wired or accepted in this phase. */
export class OfflineMetaReadConnector implements MetaReadPort {
 readonly evidenceKind='MOCK' as const;
 readonly #stats:MetaReadStats[]=[];
 constructor(private readonly secrets:MetaSecretStore,private readonly fetchFixture:typeof fetch,private readonly maxPages=5){if(fetchFixture===globalThis.fetch||!Number.isInteger(maxPages)||maxPages<1||maxPages>20)throw new MetaBoundaryError('CERTIFICATION_REQUIRED');}
 async read(c:WorkspaceMetaConnection,operation:MetaReadOperation,range?:{since:string;until:string},level:'account'|'campaign'|'adset'|'ad'='account'):Promise<RawMetaRow[]>{
  return boundedRead(c,operation,range,level,this.secrets,this.fetchFixture,this.maxPages,s=>this.#stats.push(s));
 }
 stats(){return this.#stats.map(s=>({...s}));}
}

/** Production-capable READ-only adapter. It exposes no write operation and never
 * accepts a provider URL, token, or account identifier from browser input. */
export class LiveMetaReadConnector implements MetaReadPort {
 readonly evidenceKind='REAL' as const;
 readonly #stats:MetaReadStats[]=[];
 constructor(private readonly secrets:MetaSecretStore,private readonly transport:typeof fetch=fetch,private readonly maxPages=5){if(!Number.isInteger(maxPages)||maxPages<1||maxPages>20)throw new MetaBoundaryError('INVALID_INPUT');}
 read(c:WorkspaceMetaConnection,operation:MetaReadOperation,range?:{since:string;until:string},level:'account'|'campaign'|'adset'|'ad'='account'){
  return boundedRead(c,operation,range,level,this.secrets,this.transport,this.maxPages,s=>this.#stats.push(s));
 }
 stats(){return this.#stats.map(s=>({...s}));}
}
