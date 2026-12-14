import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {inspect} from 'node:util';
import {z} from 'zod';
import {MetaRepository,assertMetaSafe} from './repository.js';
import {MetaCredentialVault} from './credential-vault.js';
import {MetaAuthorizationError,MetaAccountChoiceSchema,type MetaAuthorizationPort} from './authorization-contract.js';
import type {MetaAuthorizationConfig} from './authorization-config.js';
import {assertNoSecrets} from '../../core/agent-runtime/secret-guard.js';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
type Attempt={id:string;status:string;credential_reference:string|null;discovery:unknown;expires_at:Date|string};
export class MetaAuthorizationService {
 readonly vault:MetaCredentialVault|null;
 constructor(readonly repository:MetaRepository,private readonly config:MetaAuthorizationConfig|null,private readonly port:MetaAuthorizationPort,private readonly enabled=false,private readonly now:()=>Date=()=>new Date()) {this.vault=config?new MetaCredentialVault(repository.database,config.encryptionKey,now):null;}
 async begin(workspaceId:string,ownerSession:string,consent:unknown){
  if(consent!==true)throw new MetaAuthorizationError('AUTH_DENIED');if(!this.config)throw new MetaAuthorizationError('CONFIGURATION_REQUIRED');if(!this.enabled)throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');
  const state=randomBytes(32).toString('base64url'),attemptId=randomUUID();
  await this.repository.database.transaction(async tx=>{await tx.query('SELECT id FROM meta_workspaces WHERE id=$1 FOR UPDATE',[workspaceId]);await tx.query("UPDATE meta_oauth_secret_vault SET revoked_at=$3 WHERE workspace_id=$1 AND attempt_id IN (SELECT id FROM meta_authorization_attempts WHERE workspace_id=$1 AND owner_session_hash=$2 AND status='SELECT_ACCOUNT')",[workspaceId,hash(ownerSession),this.now().toISOString()]);await tx.query("UPDATE meta_authorization_attempts SET status='INVALID',consumed_at=$3 WHERE workspace_id=$1 AND owner_session_hash=$2 AND status IN ('CONNECTING','SELECT_ACCOUNT')",[workspaceId,hash(ownerSession),this.now().toISOString()]);await tx.query("INSERT INTO meta_authorization_attempts(id,workspace_id,owner_session_hash,state_hash,expires_at,status,evidence_kind) VALUES($1,$2,$3,$4,$5,'CONNECTING',$6)",[attemptId,workspaceId,hash(ownerSession),hash(state),new Date(this.now().getTime()+600_000).toISOString(),this.port.evidenceKind]);});
  const url=new URL(`https://www.facebook.com/${this.config.graphVersion}/dialog/oauth`);url.searchParams.set('client_id',this.config.appId);url.searchParams.set('redirect_uri',this.config.redirectUri);url.searchParams.set('state',state);url.searchParams.set('response_type','code');url.searchParams.set('scope','ads_read');return {authorizationUrl:url.toString()};
 }
 async callback(workspaceId:string,ownerSession:string,input:{state?:string;code?:string;denied?:boolean;providerError?:boolean}){
  if(!input.state||!/^[A-Za-z0-9_-]{43}$/.test(input.state))throw new MetaAuthorizationError('STATE_INVALID');
  const r=await this.repository.database.query<Attempt>("UPDATE meta_authorization_attempts SET consumed_at=$4 WHERE workspace_id=$1 AND owner_session_hash=$2 AND state_hash=$3 AND consumed_at IS NULL AND status='CONNECTING' RETURNING id,status,credential_reference,discovery,expires_at",[workspaceId,hash(ownerSession),hash(input.state),this.now().toISOString()]);const a=r.rows[0];if(!a)throw new MetaAuthorizationError('STATE_INVALID');
  try{
   if(new Date(a.expires_at).getTime()<=this.now().getTime())throw new MetaAuthorizationError('AUTH_EXPIRED');if(input.denied)throw new MetaAuthorizationError('AUTH_DENIED');
   if(input.providerError)throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');
   if(!input.code||input.code.length>4000||!this.config||!this.vault||!this.enabled)throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');
   const result=await this.port.exchangeCode(input.code);
   if(result.expiresAt!==null&&!z.iso.datetime().safeParse(result.expiresAt).success)throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');
   if(result.expiresAt&&new Date(result.expiresAt).getTime()<=this.now().getTime())throw new MetaAuthorizationError('AUTH_EXPIRED');
   const permissions=await this.port.permissions(result.token);if(!permissions.includes('ads_read'))throw new MetaAuthorizationError('AUTH_PERMISSION_MISSING');
   const choices=z.array(MetaAccountChoiceSchema).max(500).parse(await this.port.discoverAccounts(result.token));assertNoSecrets(choices,'Meta account discovery',[result.token,this.config.appSecret]);assertMetaSafe(choices);
   const referenceId=await this.vault.put(workspaceId,a.id,result.token,result.expiresAt);
   try{const updated=await this.repository.database.query("UPDATE meta_authorization_attempts SET credential_reference=$3,discovery=$4::jsonb,status='SELECT_ACCOUNT' WHERE workspace_id=$1 AND id=$2 AND status='CONNECTING'",[workspaceId,a.id,referenceId,JSON.stringify(choices)]);if(!updated.rowCount)throw new MetaAuthorizationError('STATE_INVALID');}catch{await this.vault.revoke(workspaceId,referenceId);throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');}
   return {status:'SELECT_ACCOUNT'};
  }catch(error){const code=error instanceof MetaAuthorizationError?error.code:'AUTH_PROVIDER_ERROR';const status=code==='AUTH_DENIED'?'DENIED':code==='AUTH_EXPIRED'?'EXPIRED':code==='AUTH_PERMISSION_MISSING'?'PERMISSION_LIMITED':'ERROR';await this.repository.database.query("UPDATE meta_authorization_attempts SET status=$3,error_code=$4 WHERE workspace_id=$1 AND id=$2 AND status='CONNECTING'",[workspaceId,a.id,status,code]);throw new MetaAuthorizationError(code);}
 }
 async latest(workspaceId:string,ownerSession:string){const r=await this.repository.database.query<Attempt>('SELECT id,status,credential_reference,discovery,expires_at FROM meta_authorization_attempts WHERE workspace_id=$1 AND owner_session_hash=$2 ORDER BY created_at DESC LIMIT 1',[workspaceId,hash(ownerSession)]);return r.rows[0]??null;}
 async choices(workspaceId:string,ownerSession:string){const a=await this.latest(workspaceId,ownerSession);if(!a||a.status!=='SELECT_ACCOUNT')return {status:a?.status??'NOT_CONNECTED',accounts:[]};return {status:'SELECT_ACCOUNT',accounts:z.array(MetaAccountChoiceSchema).parse(a.discovery)};}
 async select(workspaceId:string,ownerSession:string,input:unknown){
  const value=z.object({accountId:z.string().regex(/^\d{1,40}$/)}).strict().parse(input),a=await this.latest(workspaceId,ownerSession);
  if(!a||a.status!=='SELECT_ACCOUNT'||!a.credential_reference||!this.vault||!this.config||!this.enabled)throw new MetaAuthorizationError('ACCOUNT_SELECTION_INVALID');
  if(new Date(a.expires_at).getTime()<=this.now().getTime())throw new MetaAuthorizationError('AUTH_EXPIRED');
  const choices=z.array(MetaAccountChoiceSchema).parse(a.discovery);if(!choices.some(c=>c.id===value.accountId))throw new MetaAuthorizationError('ACCOUNT_SELECTION_INVALID');
  const selected=await this.vault.withToken(workspaceId,a.id,a.credential_reference,async token=>{const permissions=await this.port.permissions(token);if(!permissions.includes('ads_read'))throw new MetaAuthorizationError('AUTH_PERMISSION_MISSING');const v=MetaAccountChoiceSchema.parse(await this.port.verifyAccount(token,value.accountId));assertNoSecrets(v,'Meta selected account',[token,this.config!.appSecret]);assertMetaSafe(v);if(v.id!==value.accountId)throw new MetaAuthorizationError('ACCOUNT_SELECTION_INVALID');return v;});
  await this.repository.database.transaction(async tx=>{
   await tx.query('SELECT id FROM meta_workspaces WHERE id=$1 FOR UPDATE',[workspaceId]);
   const locked=await tx.query("UPDATE meta_authorization_attempts SET status='COMPLETED' WHERE workspace_id=$1 AND id=$2 AND status='SELECT_ACCOUNT' RETURNING id",[workspaceId,a.id]);if(!locked.rowCount)throw new MetaAuthorizationError('ACCOUNT_SELECTION_INVALID');
   const old=await this.repository.connection(workspaceId,tx),id=old?.connectionId??randomUUID();
   if(old?.adAccountId!==undefined&&old.adAccountId!==selected.id)throw new MetaAuthorizationError('ACCOUNT_SELECTION_INVALID');
   if(old?.credentialReference)await this.vault!.revoke(workspaceId,old.credentialReference,tx);
   await tx.query('DELETE FROM meta_credential_references WHERE workspace_id=$1',[workspaceId]);
   const now=this.now().toISOString();await tx.query("INSERT INTO workspace_meta_connections(connection_id,workspace_id,ad_account_id,business_id,graph_version,status,scopes,read_capability,connected_at,last_verified_at) VALUES($1,$2,$3,$4,$5,'CONNECTED',ARRAY['ads_read'],true,$6,$6) ON CONFLICT(workspace_id) DO UPDATE SET business_id=$4,graph_version=$5,status='CONNECTED',scopes=ARRAY['ads_read'],read_capability=true,connected_at=$6,last_verified_at=$6,connection_error=NULL",[id,workspaceId,selected.id,selected.businessId,this.config!.graphVersion,now]);
   await tx.query("INSERT INTO meta_credential_references(reference_id,workspace_id,connection_id,backend) VALUES($1,$2,$3,'SECRET_SERVICE')",[a.credential_reference,workspaceId,id]);
   await tx.query("INSERT INTO meta_connection_authorization(connection_id,workspace_id,credential_reference,account_name,business_name,expires_at,lifecycle,evidence_kind) SELECT $1,$2,$3,$4,$5,expires_at,'CONNECTED',$6 FROM meta_oauth_secret_vault WHERE reference_id=$3 ON CONFLICT(connection_id) DO UPDATE SET credential_reference=$3,account_name=$4,business_name=$5,expires_at=EXCLUDED.expires_at,lifecycle='CONNECTED',evidence_kind=$6",[id,workspaceId,a.credential_reference,selected.name,selected.businessName,this.port.evidenceKind]);
  });return {connected:true};
 }
 async disconnect(workspaceId:string){await this.repository.database.transaction(async tx=>{await tx.query('UPDATE meta_oauth_secret_vault SET revoked_at=$2 WHERE workspace_id=$1 AND revoked_at IS NULL',[workspaceId,this.now().toISOString()]);await tx.query("UPDATE meta_authorization_attempts SET status='DISCONNECTED',consumed_at=COALESCE(consumed_at,$2) WHERE workspace_id=$1",[workspaceId,this.now().toISOString()]);await tx.query("UPDATE meta_connection_authorization SET lifecycle='DISCONNECTED' WHERE workspace_id=$1",[workspaceId]);await tx.query("UPDATE workspace_meta_connections SET status='NOT_CONNECTED',read_capability=false,scopes='{}',connected_at=NULL,last_verified_at=NULL WHERE workspace_id=$1",[workspaceId]);await tx.query('DELETE FROM meta_credential_references WHERE workspace_id=$1',[workspaceId]);});}
 /** Passive expiry check only; never calls Meta or claims automatic refresh. */
 async lifecycle(workspaceId:string){
  const r=await this.repository.database.query<{account_name:string;business_name:string|null;expires_at:Date|string|null;lifecycle:string;evidence_kind:string;credential_reference:string}>('SELECT account_name,business_name,expires_at,lifecycle,evidence_kind,credential_reference FROM meta_connection_authorization WHERE workspace_id=$1',[workspaceId]),row=r.rows[0];
  if(!row)return null;
  const expired=row.expires_at&&new Date(row.expires_at).getTime()<=this.now().getTime();
  if(expired&&!['DISCONNECTED','REVOKED','EXPIRED'].includes(row.lifecycle)){await this.repository.database.transaction(async tx=>{await tx.query("UPDATE meta_connection_authorization SET lifecycle='EXPIRED' WHERE workspace_id=$1",[workspaceId]);await tx.query("UPDATE workspace_meta_connections SET status='NEEDS_RECONNECT',read_capability=false,connection_error='EXPIRED' WHERE workspace_id=$1",[workspaceId]);});row.lifecycle='EXPIRED';}
  const expiring=!expired&&row.expires_at&&new Date(row.expires_at).getTime()-this.now().getTime()<86_400_000;
  return {accountName:row.account_name,businessName:row.business_name,expiresAt:row.expires_at?new Date(row.expires_at).toISOString():null,lifecycle:expiring&&row.lifecycle==='CONNECTED'?'EXPIRING':row.lifecycle,evidenceKind:row.evidence_kind};
 }
 async invalidate(workspaceId:string,reason:'REVOKED'|'PERMISSION_CHANGED'){
  await this.repository.database.transaction(async tx=>{await tx.query('UPDATE meta_connection_authorization SET lifecycle=$2 WHERE workspace_id=$1',[workspaceId,reason]);await tx.query("UPDATE workspace_meta_connections SET status=$2,read_capability=false,scopes='{}',connection_error=$3 WHERE workspace_id=$1",[workspaceId,reason==='REVOKED'?'NEEDS_RECONNECT':'PERMISSION_LIMITED',reason==='REVOKED'?'EXPIRED':'PERMISSION_LIMITED']);if(reason==='REVOKED')await tx.query('UPDATE meta_oauth_secret_vault SET revoked_at=$2 WHERE workspace_id=$1',[workspaceId,this.now().toISOString()]);});
 }
 toJSON(){return {boundary:'WORKSPACE_META_AUTHORIZATION',realTransportEnabled:false};}
 [inspect.custom](){return this.toJSON();}
}
