import {randomUUID} from 'node:crypto';
import type {ApplicationDatabase} from '../../database/database.js';
import type {SqlExecutor} from '../../database/database.js';
import {z} from 'zod';
import {MetaPrepareSchema,WorkspaceMetaConnectionV1Schema,MetaPerformanceSnapshotV1Schema,type WorkspaceMetaConnection,type MetaPerformanceSnapshot} from '../../schemas/meta/v1/meta.schema.js';
import {MarketingPerformanceAnalysisRecordV1Schema,type MarketingPerformanceAnalysisRecordV1} from '../../schemas/meta/v1/marketing-performance-analysis.schema.js';
import {assertNoSecrets} from '../../core/agent-runtime/secret-guard.js';
import {MetaBoundaryError} from './errors.js';
export function assertMetaSafe(value:unknown){assertNoSecrets(value,'Meta business boundary');if(/\bEAA[A-Za-z0-9_-]{16,}\b/.test(JSON.stringify(value)))throw new MetaBoundaryError('INVALID_INPUT');}
export class MetaRepository {
 constructor(readonly database:ApplicationDatabase){}
 async deploymentWorkspaceId(){const r=await this.database.query<{id:string}>('SELECT id FROM meta_workspaces WHERE deployment_default=true');if(!r.rows[0])throw new MetaBoundaryError('NOT_CONNECTED');return r.rows[0].id;}
 async connection(workspaceId:string,executor:SqlExecutor=this.database):Promise<WorkspaceMetaConnection|null>{
  const r=await executor.query<{value:Record<string,unknown>}>(`SELECT jsonb_build_object('schemaVersion','1.0.0','connectionId',c.connection_id,'workspaceId',c.workspace_id,'provider','META','status',c.status,'businessId',c.business_id,'adAccountId',c.ad_account_id,'graphVersion',c.graph_version,'scopes',c.scopes,'readCapability',c.read_capability,'writeCapability',c.write_capability,'tokenReference',r.reference_id,'credentialReference',r.reference_id,'connectedAt',c.connected_at,'lastVerifiedAt',c.last_verified_at,'lastSyncAt',c.last_sync_at,'connectionError',c.connection_error) AS value FROM workspace_meta_connections c LEFT JOIN meta_credential_references r ON (r.workspace_id=c.workspace_id AND r.connection_id=c.connection_id) WHERE c.workspace_id=$1`,[workspaceId]);
  if(!r.rows[0])return null;const v=r.rows[0].value;for(const key of ['connectedAt','lastVerifiedAt','lastSyncAt'])if(typeof v[key]==='string')v[key]=new Date(v[key] as string).toISOString();return WorkspaceMetaConnectionV1Schema.parse(v);
 }
 async prepare(workspaceId:string,input:unknown){
  const v=MetaPrepareSchema.parse(input);assertMetaSafe(v);
  // No upsert of an existing connection/account: replacement needs separate owner flow.
  await this.database.transaction(async tx=>{const current=await tx.query('SELECT connection_id FROM workspace_meta_connections WHERE workspace_id=$1 FOR UPDATE',[workspaceId]);if(current.rowCount)throw new MetaBoundaryError('INVALID_INPUT');await tx.query('INSERT INTO workspace_meta_connections(connection_id,workspace_id,ad_account_id,business_id,graph_version) VALUES($1,$2,$3,$4,$5)',[randomUUID(),workspaceId,v.adAccountId,v.businessId,v.graphVersion]);});
  return this.connection(workspaceId);
 }
 /** Owner-initiated, environment-backed READ preparation. This stores only
  * account metadata and a scoped reference; it never reads or stores a token. */
 async prepareSecureEnvironmentRead(workspaceId:string,input:unknown){
  const v=MetaPrepareSchema.parse(input);assertMetaSafe(v);
  await this.database.transaction(async tx=>{
   await tx.query('SELECT id FROM meta_workspaces WHERE id=$1 FOR UPDATE',[workspaceId]);
   const current=await tx.query<{connection_id:string;ad_account_id:string;graph_version:string;business_id:string|null}>(
    'SELECT connection_id,ad_account_id,graph_version,business_id FROM workspace_meta_connections WHERE workspace_id=$1 FOR UPDATE',[workspaceId]);
   const row=current.rows[0];
   if(row&&(row.ad_account_id!==v.adAccountId||row.graph_version!==v.graphVersion||row.business_id!==v.businessId))throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
   const connectionId=row?.connection_id??randomUUID();
   if(!row)await tx.query('INSERT INTO workspace_meta_connections(connection_id,workspace_id,ad_account_id,business_id,graph_version) VALUES($1,$2,$3,$4,$5)',[connectionId,workspaceId,v.adAccountId,v.businessId,v.graphVersion]);
   const reference=await tx.query<{backend:string}>('SELECT backend FROM meta_credential_references WHERE workspace_id=$1 AND connection_id=$2',[workspaceId,connectionId]);
   if(reference.rows[0]&&reference.rows[0].backend!=='SECURE_ENV')throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
   if(!reference.rows[0])await tx.query("INSERT INTO meta_credential_references(reference_id,workspace_id,connection_id,backend) VALUES($1,$2,$3,'SECURE_ENV')",[randomUUID(),workspaceId,connectionId]);
  });
  return this.connection(workspaceId);
 }
 async prepareOwnerVaultRead(workspaceId:string,input:unknown,referenceId:string){
  const v=MetaPrepareSchema.parse(input);assertMetaSafe(v);const reference=z.string().uuid().parse(referenceId);
  await this.database.transaction(async tx=>{
   const workspace=await tx.query('SELECT id FROM meta_workspaces WHERE id=$1 AND deployment_default=true FOR UPDATE',[workspaceId]);
   if(!workspace.rowCount)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
   const current=await tx.query<{connection_id:string;ad_account_id:string;graph_version:string;business_id:string|null}>(
    'SELECT connection_id,ad_account_id,graph_version,business_id FROM workspace_meta_connections WHERE workspace_id=$1 FOR UPDATE',[workspaceId]);
   const row=current.rows[0];
   if(row&&(row.ad_account_id!==v.adAccountId||row.graph_version!==v.graphVersion||row.business_id!==v.businessId))throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
   const connectionId=row?.connection_id??randomUUID();
   if(!row)await tx.query('INSERT INTO workspace_meta_connections(connection_id,workspace_id,ad_account_id,business_id,graph_version) VALUES($1,$2,$3,$4,$5)',[connectionId,workspaceId,v.adAccountId,v.businessId,v.graphVersion]);
   const credential=await tx.query<{reference_id:string;backend:string}>('SELECT reference_id,backend FROM meta_credential_references WHERE workspace_id=$1 AND connection_id=$2',[workspaceId,connectionId]);
   if(credential.rows[0]&&(credential.rows[0].backend!=='SECRET_SERVICE'||credential.rows[0].reference_id!==reference))throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
   if(!credential.rows[0])await tx.query("INSERT INTO meta_credential_references(reference_id,workspace_id,connection_id,backend) VALUES($1,$2,$3,'SECRET_SERVICE')",[reference,workspaceId,connectionId]);
  });
  return this.connection(workspaceId);
 }
 async suspendRead(workspaceId:string){await this.database.query("UPDATE workspace_meta_connections SET status='NOT_CONNECTED',scopes='{}',read_capability=false,connected_at=NULL,last_verified_at=NULL,connection_error=NULL WHERE workspace_id=$1",[workspaceId]);}
 async disconnect(workspaceId:string){await this.database.transaction(async tx=>{await tx.query("UPDATE workspace_meta_connections SET status='NOT_CONNECTED',scopes='{}',read_capability=false,connected_at=NULL,last_verified_at=NULL,connection_error=NULL WHERE workspace_id=$1",[workspaceId]);await tx.query('DELETE FROM meta_credential_references WHERE workspace_id=$1',[workspaceId]);});}
 /** Trusted deployment hook only; deliberately NOT exposed over HTTP. The secret
  * backend must first bind the same workspace/connection/reference out of band. */
 async registerCredentialReference(scope:{workspaceId:string;connectionId:string;referenceId:string},backend:'SECURE_ENV'|'SECRET_SERVICE'){
  const value=z.object({workspaceId:z.uuid(),connectionId:z.uuid(),referenceId:z.uuid()}).strict().parse(scope);z.enum(['SECURE_ENV','SECRET_SERVICE']).parse(backend);
  const c=await this.connection(value.workspaceId);if(!c||c.connectionId!==value.connectionId)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
  await this.database.query('INSERT INTO meta_credential_references(reference_id,workspace_id,connection_id,backend) VALUES($1,$2,$3,$4)',[value.referenceId,value.workspaceId,value.connectionId,backend]);
 }
 async save(snapshot:MetaPerformanceSnapshot,executor:SqlExecutor=this.database){const s=MetaPerformanceSnapshotV1Schema.parse(snapshot);assertMetaSafe(s);const c=await this.connection(s.workspaceId,executor);if(!c||c.connectionId!==s.connectionId||c.adAccountId!==s.adAccountId)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');await executor.query('INSERT INTO meta_performance_snapshots(snapshot_id,workspace_id,connection_id,ad_account_id,date_since,date_until,captured_at,evidence_kind,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)',[s.snapshotId,s.workspaceId,s.connectionId,s.adAccountId,s.dateRange.since,s.dateRange.until,s.capturedAt,s.evidenceKind,JSON.stringify(s)]);}
 async snapshots(workspaceId:string,connectionId:string,evidenceKind:'REAL'|'MOCK'|'HISTORICAL'='REAL'){
  const r=await this.database.query<{payload:MetaPerformanceSnapshot}>('SELECT payload FROM meta_performance_snapshots WHERE workspace_id=$1 AND connection_id=$2 AND evidence_kind=$3 ORDER BY captured_at DESC LIMIT 60',[workspaceId,connectionId,evidenceKind]);return r.rows.map(row=>MetaPerformanceSnapshotV1Schema.parse(row.payload));
 }
 async markConnected(workspaceId:string,connectionId:string,at:string,executor:SqlExecutor=this.database){
  const r=await executor.query("UPDATE workspace_meta_connections SET status='CONNECTED',scopes=ARRAY['ads_read'],read_capability=true,write_capability=false,connected_at=COALESCE(connected_at,$3),last_verified_at=$3,last_sync_at=$3,connection_error=NULL WHERE workspace_id=$1 AND connection_id=$2",[workspaceId,connectionId,at]);
  if(r.rowCount!==1)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
 }
 async saveAnalysis(record:MarketingPerformanceAnalysisRecordV1){const v=MarketingPerformanceAnalysisRecordV1Schema.parse(record);assertMetaSafe(v);await this.database.query(`INSERT INTO meta_performance_analyses(analysis_id,snapshot_id,workspace_id,connection_id,created_at,provider,model,usage_call_key,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,[v.analysisId,v.snapshotId,v.workspaceId,v.connectionId,v.createdAt,v.provider,v.model,v.usageCallKey,JSON.stringify(v)]);}
 async latestAnalysis(workspaceId:string,connectionId:string,snapshotId:string){const r=await this.database.query<{payload:MarketingPerformanceAnalysisRecordV1}>('SELECT payload FROM meta_performance_analyses WHERE workspace_id=$1 AND connection_id=$2 AND snapshot_id=$3 ORDER BY created_at DESC LIMIT 1',[workspaceId,connectionId,snapshotId]);return r.rows[0]?MarketingPerformanceAnalysisRecordV1Schema.parse(r.rows[0].payload):null;}
}
