import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {MetaPerformanceSnapshotV1Schema,type Metric,type MetaPerformanceSnapshot,type WorkspaceMetaConnection} from '../../schemas/meta/v1/meta.schema.js';
import type {RawMetaRow} from './read-connector.js';
import {MetaBoundaryError} from './errors.js';
export const VerifiedLeadMappingSchema=z.object({actionType:z.enum(['lead','onsite_conversion.lead_grouped','offsite_conversion.fb_pixel_lead']),verificationReference:z.string().regex(/^[A-Za-z0-9_.:-]{8,80}$/)}).strict();
export type VerifiedLeadMapping=z.infer<typeof VerifiedLeadMappingSchema>;
export const unavailable=():Metric=>({value:null,provenance:'UNAVAILABLE',source:null});
// Ported from old Marketing normalizer: missing/null/empty must NOT become zero.
function numberOrNull(v:unknown){if(v===undefined||v===null||v===''||(typeof v!=='number'&&typeof v!=='string'))return null;const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;}
function raw(v:unknown,source:string):Metric {const value=numberOrNull(v);return value===null?unavailable():{value,provenance:'META_RAW',source};}
function text(v:unknown){return typeof v==='string'?v:null;}
function id(v:unknown){return typeof v==='string'&&/^\d{1,40}$/.test(v)?v:null;}
export function mapMetaPerformance(connection:WorkspaceMetaConnection,range:{since:string;until:string},account:RawMetaRow,metadata:{campaigns:RawMetaRow[];adsets:RawMetaRow[];ads:RawMetaRow[]},insights:Record<'account'|'campaign'|'adset'|'ad',RawMetaRow[]>,evidenceKind:'REAL'|'MOCK'|'HISTORICAL',leadMapping?:VerifiedLeadMapping):MetaPerformanceSnapshot {
 if(leadMapping)VerifiedLeadMappingSchema.parse(leadMapping);
 if(account.id!==`act_${connection.adAccountId}`&&account.id!==connection.adAccountId)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
 if(typeof account.currency!=='string'||!/^[A-Z]{3}$/.test(account.currency))throw new MetaBoundaryError('READ_FAILED');
 const entities:MetaPerformanceSnapshot['entities']=[];
 for(const level of ['account','campaign','adset','ad'] as const){
  const metadataRows=level==='account'?[account]:metadata[level==='campaign'?'campaigns':level==='adset'?'adsets':'ads'];
  const insightById=new Map<string,RawMetaRow>();
  for(const r of insights[level]){
   if(r.account_id!==undefined&&r.account_id!==connection.adAccountId)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
   const entityId=level==='account'?connection.adAccountId:id(r[`${level==='adset'?'adset':level}_id`]);
   if(!entityId)throw new MetaBoundaryError('READ_FAILED');
   if(insightById.has(entityId))throw new MetaBoundaryError('READ_FAILED');
   insightById.set(entityId,r);
  }
  const entityIds=[...new Set([...metadataRows.map(m=>id(m.id)).filter((v):v is string=>Boolean(v)),...insightById.keys()])];
  for(const entityId of entityIds){
   const r=insightById.get(entityId)??{};
   const meta=level==='account'?account:metadataRows.find(m=>m.id===entityId)??{};
   for(const key of ['campaign_id','adset_id'])if(meta[key]!==undefined&&r[key]!==undefined&&meta[key]!==r[key])throw new MetaBoundaryError('READ_FAILED');
   const spend=raw(r.spend,'spend');
   const actionRows=Array.isArray(r.actions)?r.actions as RawMetaRow[]:[];
   const costs=Array.isArray(r.cost_per_action_type)?r.cost_per_action_type as RawMetaRow[]:[];
   const actions=actionRows.filter(a=>typeof a?.action_type==='string'&&/^[a-zA-Z0-9_.]{1,120}$/.test(a.action_type)).map(a=>{
    const actionType=String(a.action_type),count=raw(a.value,`actions.${actionType}`),matchingCosts=costs.filter(c=>c.action_type===actionType);
    const metaCost=matchingCosts.length===1?raw(matchingCosts[0]?.value,`cost_per_action_type.${actionType}`):unavailable();
    const costPerResult:Metric=metaCost.value!==null?metaCost:spend.value!==null&&count.value!==null&&count.value>0?{value:Math.round(spend.value/count.value*1e6)/1e6,provenance:'DERIVED',source:`spend/actions.${actionType}`}:unavailable();
    return {actionType,count,costPerResult};
   });
   // Select ONE explicitly verified action definition; never sum overlapping aliases.
   const leadActions=leadMapping?actions.filter(a=>a.actionType===leadMapping.actionType):[];
   const lead=leadActions.length===1?leadActions[0]:undefined;
   if(lead?.count.value!==null&&lead?.count.value!==undefined)lead.count.source=`${lead.count.source}|verified:${leadMapping?.verificationReference}`;
   const status=text(meta.status)??(level==='account'&&typeof account.account_status==='number'?String(account.account_status):null);
   const metaCreative=meta.creative&&typeof meta.creative==='object'&&!Array.isArray(meta.creative)?id((meta.creative as RawMetaRow).id):null;
   const rawDateRange={since:text(r.date_start),until:text(r.date_stop)};
   if((rawDateRange.since!==null||rawDateRange.until!==null)&&(rawDateRange.since!==range.since||rawDateRange.until!==range.until))throw new MetaBoundaryError('READ_FAILED');
   const hasRawRange=rawDateRange.since===range.since&&rawDateRange.until===range.until;
   entities.push({level,id:entityId,name:text(meta.name),objective:text(meta.objective),campaignId:level==='campaign'?entityId:id(meta.campaign_id)??id(r.campaign_id),adSetId:level==='adset'?entityId:id(meta.adset_id)??id(r.adset_id),status,effectiveStatus:text(meta.effective_status),statusProvenance:status!==null||typeof meta.effective_status==='string'?'META_RAW':'UNAVAILABLE',creativeAssetReference:metaCreative,dateRange:hasRawRange?{since:rawDateRange.since!,until:rawDateRange.until!}:range,dateRangeProvenance:hasRawRange?'META_RAW':'REQUEST_CONTEXT',currency:account.currency,currencyProvenance:'META_RAW',metrics:{spend,impressions:raw(r.impressions,'impressions'),reach:raw(r.reach,'reach'),clicks:raw(r.clicks,'clicks'),ctr:raw(r.ctr,'ctr'),cpm:raw(r.cpm,'cpm'),cpc:raw(r.cpc,'cpc'),leads:lead?.count??unavailable(),cpl:lead?.count.value!==null&&lead?.count.value!==undefined&&lead.count.value>0?lead.costPerResult:unavailable()},actions});
  }
 }
 return MetaPerformanceSnapshotV1Schema.parse({schemaVersion:'1.0.0',snapshotId:randomUUID(),workspaceId:connection.workspaceId,connectionId:connection.connectionId,adAccountId:connection.adAccountId,accountName:text(account.name),accountTimezone:text(account.timezone_name),capturedAt:new Date().toISOString(),evidenceKind,dateRange:range,entities});
}
