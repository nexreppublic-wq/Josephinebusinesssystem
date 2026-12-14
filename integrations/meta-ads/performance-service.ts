import {randomUUID} from 'node:crypto';
import {MetaRangeSchema,type MetaErrorCode,type MetaPerformanceSnapshot} from '../../schemas/meta/v1/meta.schema.js';
import type {MetaReadPort} from './read-connector.js';
import {MetaRepository} from './repository.js';
import {mapMetaPerformance,type VerifiedLeadMapping} from './performance-mapping.js';
import {MetaBoundaryError} from './errors.js';
import {buildPerformanceReview} from './performance-review.js';
export type MetaEmployee='marketing-manager'|'ads-specialist';
export function assertMetaCapability(employee:string,capability:string){if(!['marketing-manager','ads-specialist'].includes(employee)||capability!=='META_READ')throw new MetaBoundaryError('PERMISSION_LIMITED');}
export function projectMetaPerformance(snapshots:MetaPerformanceSnapshot[],employee:MetaEmployee){
 assertMetaCapability(employee,'META_READ');const latest=snapshots[0];
 const select=(s:MetaPerformanceSnapshot)=>s.entities.filter(e=>employee==='marketing-manager'?['account','campaign'].includes(e.level):e.level!=='account');
 return {snapshotId:latest?.snapshotId??null,evidenceKind:latest?.evidenceKind??null,capturedAt:latest?.capturedAt??null,dateRange:latest?.dateRange??null,accountName:latest?.accountName??null,accountTimezone:latest?.accountTimezone??null,rows:latest?select(latest):[],allRows:latest?.entities??[],trend:snapshots.map(s=>({snapshotId:s.snapshotId,dateRange:s.dateRange,rows:select(s)})),comparison:latest?select(latest).filter(e=>e.level==='campaign'):[],review:latest?buildPerformanceReview(latest):null};
}
export function dateRangeForPreset(days:7|14|30,timeZone:string,now=new Date()){
 let parts:Intl.DateTimeFormatPart[];try{parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);}catch{throw new MetaBoundaryError('INVALID_INPUT');}
 const get=(type:string)=>parts.find(p=>p.type===type)?.value??'';const until=`${get('year')}-${get('month')}-${get('day')}`;MetaRangeSchema.parse({since:until,until});
 const start=new Date(`${until}T00:00:00Z`);start.setUTCDate(start.getUTCDate()-(days-1));return MetaRangeSchema.parse({since:start.toISOString().slice(0,10),until});
}
export class MetaPerformanceService {
 constructor(readonly repository:MetaRepository){}
 async view(workspaceId:string,employee:MetaEmployee,rangeInput?:unknown){
  assertMetaCapability(employee,'META_READ');const range=rangeInput?MetaRangeSchema.parse(rangeInput):null;
  const runtime=await this.repository.database.query<{status:string}>('SELECT status FROM agent_registry WHERE agent_id=$1',[employee]);
  const c=await this.repository.connection(workspaceId);
  const code:MetaErrorCode|null=!c||c.status==='NOT_CONNECTED'?'NOT_CONNECTED':c.status==='NEEDS_RECONNECT'?'EXPIRED':c.status==='PERMISSION_LIMITED'?'PERMISSION_LIMITED':c.status==='ERROR'?c.connectionError??'READ_FAILED':null;
  const all=!code&&c?await this.repository.snapshots(workspaceId,c.connectionId):[];
  const snapshots=range?all.filter(s=>s.dateRange.since===range.since&&s.dateRange.until===range.until):all;
  const projection=projectMetaPerformance(snapshots,employee);const analysis=projection.snapshotId&&c?await this.repository.latestAnalysis(workspaceId,c.connectionId,projection.snapshotId):null;
  return {...projection,analysis,state:code??(snapshots.length?'READY':'NO_DATA'),connection:{status:c?.status??'NOT_CONNECTED',lastSyncAt:c?.lastSyncAt??null},capabilities:{aiRuntime:runtime.rows[0]?.status??'NOT_INSTALLED',metaRead:code?'NOT_CONNECTED':'CONNECTED',metaWrite:'NOT_ENABLED',metaCreate:'NOT_ENABLED',metaLaunch:'NOT_ENABLED'}};
 }
 async manualRefresh(workspaceId:string,employee:MetaEmployee,range:unknown):Promise<never>{assertMetaCapability(employee,'META_READ');MetaRangeSchema.parse(range);const c=await this.repository.connection(workspaceId);if(!c)throw new MetaBoundaryError('NOT_CONNECTED');throw new MetaBoundaryError('CERTIFICATION_REQUIRED');}
 async refreshReal(workspaceId:string,connectionId:string,employee:MetaEmployee,rangeInput:unknown,port:MetaReadPort,leadMapping?:VerifiedLeadMapping,expected?:{currency?:string;timezone?:string}){
  assertMetaCapability(employee,'META_READ');const range=MetaRangeSchema.parse(rangeInput);if(port.evidenceKind!=='REAL')throw new MetaBoundaryError('CERTIFICATION_REQUIRED');
  const c=await this.repository.connection(workspaceId);if(!c||c.connectionId!==connectionId)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
  try{
   const account=(await port.read(c,'account'))[0];if(!account)throw new MetaBoundaryError('READ_FAILED');
   const metadata={campaigns:await port.read(c,'campaigns'),adsets:await port.read(c,'adsets'),ads:await port.read(c,'ads')};
   const insights={account:await port.read(c,'insights',range,'account'),campaign:await port.read(c,'insights',range,'campaign'),adset:await port.read(c,'insights',range,'adset'),ad:await port.read(c,'insights',range,'ad')};
   const snapshot=mapMetaPerformance(c,range,account,metadata,insights,'REAL',leadMapping);if(expected?.currency&&snapshot.entities[0]?.currency!==expected.currency)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');if(expected?.timezone&&snapshot.accountTimezone!==expected.timezone)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');const at=new Date().toISOString();
   await this.repository.database.transaction(async tx=>{await this.repository.save(snapshot,tx);await tx.query("INSERT INTO meta_sync_records(sync_id,workspace_id,connection_id,trigger_type,status,evidence_kind) VALUES($1,$2,$3,'MANUAL','SUCCEEDED','REAL')",[randomUUID(),workspaceId,connectionId]);await this.repository.markConnected(workspaceId,connectionId,at,tx);});
   return {snapshot,stats:port.stats?.()??[]};
  }catch(error){const code=error instanceof MetaBoundaryError?error.code:'READ_FAILED';await this.repository.database.query("INSERT INTO meta_sync_records(sync_id,workspace_id,connection_id,trigger_type,status,evidence_kind,error_code) VALUES($1,$2,$3,'MANUAL','FAILED','REAL',$4)",[randomUUID(),workspaceId,connectionId,code]);throw new MetaBoundaryError(code);}
 }
 /** Isolated test harness only. MOCK cannot turn connection LIVE. Never exposed via HTTP. */
 async refreshOffline(workspaceId:string,connectionId:string,employee:MetaEmployee,rangeInput:unknown,port:MetaReadPort,leadMapping?:VerifiedLeadMapping){
  assertMetaCapability(employee,'META_READ');const range=MetaRangeSchema.parse(rangeInput);if(port.evidenceKind!=='MOCK')throw new MetaBoundaryError('CERTIFICATION_REQUIRED');
  const c=await this.repository.connection(workspaceId);if(!c||c.connectionId!==connectionId)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
  try{
   const account=(await port.read(c,'account'))[0];if(!account)throw new MetaBoundaryError('READ_FAILED');
   const metadata={campaigns:await port.read(c,'campaigns'),adsets:await port.read(c,'adsets'),ads:await port.read(c,'ads')};
   const insights={account:await port.read(c,'insights',range,'account'),campaign:await port.read(c,'insights',range,'campaign'),adset:await port.read(c,'insights',range,'adset'),ad:await port.read(c,'insights',range,'ad')};
   const s=mapMetaPerformance(c,range,account,metadata,insights,'MOCK',leadMapping);
   await this.repository.database.transaction(async tx=>{await this.repository.save(s,tx);await tx.query("INSERT INTO meta_sync_records(sync_id,workspace_id,connection_id,trigger_type,status,evidence_kind) VALUES($1,$2,$3,'MANUAL','SUCCEEDED','MOCK')",[randomUUID(),workspaceId,connectionId]);});return s;
  }catch(error){const code=error instanceof MetaBoundaryError?error.code:'READ_FAILED';await this.repository.database.query("INSERT INTO meta_sync_records(sync_id,workspace_id,connection_id,trigger_type,status,evidence_kind,error_code) VALUES($1,$2,$3,'MANUAL','FAILED','MOCK',$4)",[randomUUID(),workspaceId,connectionId,code]);throw new MetaBoundaryError(code);}
 }
}
