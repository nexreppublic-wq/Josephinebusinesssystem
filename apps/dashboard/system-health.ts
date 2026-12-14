import type {ApplicationDatabase} from '../../database/database.js';
import {ProviderUsageRecordV1Schema} from '../../core/usage/provider-usage.service.js';
const employeeIds=['marketing-manager','brand-ambassador','ads-specialist','sales-consultant'] as const;
type State='NORMAL'|'ABNORMAL'|'UNKNOWN';
const observation=(state:State,reason:string)=>({state,reason});
/** Read-only local observations, not a connectivity test, credential reader,
 * License activation or official billing/credit API. No outbox synchronization. */
export async function systemHealth(database:ApplicationDatabase,now=new Date(),licenseAdmissionPassed=false){
 const observedAt=now.toISOString();let db=observation('UNKNOWN','NOT_OBSERVED'),brain=observation('UNKNOWN','NOT_OBSERVED');
 try{await database.query('SELECT 1 AS alive');db=observation('NORMAL','LOCAL_QUERY_SUCCEEDED');}catch{db=observation('ABNORMAL','LOCAL_QUERY_FAILED');}
 try{const result=await database.query<{count:number}>("SELECT count(*)::int AS count FROM company_brain_versions WHERE status='ACTIVE'");brain=result.rows[0]?.count?observation('UNKNOWN','ACTIVE_VERSION_RECORDED_CONTENT_NOT_VALIDATED'):observation('ABNORMAL','NO_ACTIVE_VERSION');}catch{brain=observation('UNKNOWN','BRAIN_METADATA_UNAVAILABLE');}
 const employees=[];
 for(const agentId of employeeIds){let row;
  try{const result=await database.query<{record:unknown}>("SELECT record FROM provider_usage_records WHERE record->>'agentKey'=$1 ORDER BY occurred_at DESC NULLS LAST,call_key DESC LIMIT 1",[agentId]);row=result.rows[0];}catch{/* Unknown stays unknown; never invent a healthy employee. */}
  const parsed=ProviderUsageRecordV1Schema.safeParse(row?.record),record=parsed.success?parsed.data:null;
  const stamp=record?.timestamp?Date.parse(record.timestamp):NaN,age=now.getTime()-stamp,fresh=Number.isFinite(age)&&age>=0&&age<=15*60*1000;
  const request=record?.requestDiagnostics;
  employees.push({agentId,...observation(fresh?(record!.outcome==='success'?'NORMAL':'ABNORMAL'):'UNKNOWN',record?(fresh?'LAST_RECORDED_ATTEMPT':'STALE_LAST_ATTEMPT'):'NO_USAGE_EVIDENCE'),
   lastAttempt:record?{at:record.timestamp,outcome:record.outcome,provider:record.provider,requestedModel:request?.requestedModel??null,returnedModel:record.providerResponseId?record.model:null,
    projectRef:request?.projectRef??null,failureCode:request?.failureCode??(record.outcome==='failure'?'UNKNOWN_PROVIDER_ERROR':null),providerCode:request?.providerCode??null,httpStatus:request?.httpStatus??null}:null});
 }
 const latest=employees.map(e=>e.lastAttempt).filter(e=>e!==null).sort((a,b)=>(b.at??'').localeCompare(a.at??''))[0];
 const provider=latest?observation('UNKNOWN','SEE_TIMESTAMPED_EMPLOYEE_ATTEMPTS_NO_LIVE_PROBE'):observation('UNKNOWN','NO_PROVIDER_OBSERVATION');
 return {schema:1,observedAt,dashboard:observation('NORMAL','THIS_AUTHORIZED_REQUEST_REACHED_DASHBOARD'),database:db,companyBrain:brain,
  license:licenseAdmissionPassed?observation('NORMAL','EXISTING_REQUEST_LICENSE_GATE_PASSED'):observation('UNKNOWN','NOT_REVALIDATED_NO_IDENTITY_READ_OR_ACTIVATION'),provider,employees,
  billing:{localLedger:'LOCAL_ESTIMATE_NOT_INVOICE',officialApiUsage:{state:'NOT_VERIFIED',value:null},realBalance:{state:'NOT_VERIFIED',value:null},metaWhatsApp:'SEPARATE_UNCONNECTED',railway:'SEPARATE_UNCONNECTED'},
  observationOnly:true,paidApiCalls:0};
}
