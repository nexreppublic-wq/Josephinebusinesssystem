import {createHash} from 'node:crypto';
import type {ApplicationDatabase} from '../../database/database.js';
import type {MetaCredentialScope} from './credentials.js';
import type {MetaAdsControlledWriteVault} from './owner-controlled-write.js';

export type StudentMetaAdsBinding={workspaceId:string;companyId:string;activeVersionId:string};
type Connection={connectionId:string;adAccountId:string;businessId:string|null;graphVersion:string;status:string;readCapability:boolean;referenceId:string|null};

const tokenOf=(environment:Readonly<Record<string,string|undefined>>)=>environment.META_SYSTEM_USER_ACCESS_TOKEN?.trim()??'';
// v2.3.3 M1: the credential revision binds the Workspace, the Company and the token, not the Brain version (as the
// Owner Vault binds only Workspace and Company). A new token still gives a new revision and voids ads_management proof.
const credentialRevisionOf=(binding:StudentMetaAdsBinding,token:string)=>createHash('sha256')
  .update(`student-env-meta-credential-v2:${binding.workspaceId}:${binding.companyId}:${token}`)
  .digest('hex');

export class StudentMetaAdsControlledWriteVault implements MetaAdsControlledWriteVault{
  constructor(readonly database:ApplicationDatabase,readonly binding:StudentMetaAdsBinding,
    readonly environment:Readonly<Record<string,string|undefined>>=process.env){}

  private async connection():Promise<Connection|null>{
    return (await this.database.query<Connection>(
      `SELECT c.connection_id AS "connectionId",c.ad_account_id AS "adAccountId",c.business_id AS "businessId",c.graph_version AS "graphVersion",
              c.status,c.read_capability AS "readCapability",r.reference_id AS "referenceId"
         FROM workspace_meta_connections c
         LEFT JOIN meta_credential_references r USING(workspace_id,connection_id)
        WHERE c.workspace_id=$1`,[this.binding.workspaceId])).rows[0]??null;
  }

  private async activeBrainStillMatches(){
    const row=(await this.database.query<{activeVersionId:string}>(
      `SELECT v.id::text AS "activeVersionId"
         FROM company_brain_versions v
         JOIN portable_company_brain_activations a ON a.brain_version_id=v.id
        WHERE a.workspace_id=$1 AND a.company_id=$2 AND v.status='ACTIVE'
        ORDER BY a.activated_at DESC,a.id DESC LIMIT 1`,[this.binding.workspaceId,this.binding.companyId])).rows[0];
    return row?.activeVersionId===this.binding.activeVersionId;
  }

  async status(){
    const connection=await this.connection(),configured=Boolean(connection?.referenceId&&tokenOf(this.environment));
    return {configured,state:configured&&connection?.status==='CONNECTED'&&connection.readCapability?'READ_ONLY' as const:'OFF' as const,
      activeBrainVerified:await this.activeBrainStillMatches()};
  }

  async readConfiguration(){
    const connection=await this.connection();
    if(!connection?.referenceId||!connection.businessId||connection.status!=='CONNECTED'||!connection.readCapability||!tokenOf(this.environment))
      throw new Error('OWNER_META_ADS_VAULT_NOT_CONFIGURED');
    return {state:'READ_ONLY' as const,connectionId:connection.connectionId,referenceId:connection.referenceId,
      credentialRevision:credentialRevisionOf(this.binding,tokenOf(this.environment)),
      adAccountId:connection.adAccountId,businessId:connection.businessId,graphApiVersion:connection.graphVersion,
      expectedCurrency:'MYR'};
  }

  async withToken<T>(scope:MetaCredentialScope,use:(token:string)=>Promise<T>):Promise<T>{
    const connection=await this.connection(),token=tokenOf(this.environment);
    if(!connection?.referenceId||connection.status!=='CONNECTED'||!connection.readCapability||!token
      ||scope.workspaceId!==this.binding.workspaceId||scope.connectionId!==connection.connectionId||scope.referenceId!==connection.referenceId
      ||(scope.credentialRevision!==undefined&&scope.credentialRevision!==credentialRevisionOf(this.binding,token)))
      throw new Error('OWNER_META_ADS_ACCOUNT_INACCESSIBLE');
    return use(token);
  }
}

export async function currentStudentMetaAdsBinding(database:ApplicationDatabase):Promise<StudentMetaAdsBinding|null>{
  return (await database.query<StudentMetaAdsBinding>(
    `SELECT a.workspace_id::text AS "workspaceId",a.company_id::text AS "companyId",v.id::text AS "activeVersionId"
       FROM portable_company_brain_activations a
       JOIN company_brain_versions v ON v.id=a.brain_version_id AND v.status='ACTIVE'
       JOIN meta_workspaces w ON w.id=a.workspace_id AND w.deployment_default=true
      ORDER BY a.activated_at DESC,a.id DESC LIMIT 1`)).rows[0]??null;
}

type DelegateVault=MetaAdsControlledWriteVault&{status():Promise<{configured:boolean;state:'OFF'|'READ_ONLY';activeBrainVerified:boolean}>};

/** v2.3.3 M1: the Vault of one Workspace+Company write partition. `binding` is the partition identity (its
 * activeVersionId is the Brain version the partition was opened under, kept so stored evidence stays valid).
 * Every call goes to the real Vault of the CURRENT binding, and only while the current ACTIVE Company Brain still
 * belongs to this Workspace and Company: another Company never reaches this partition. */
export class StudentCompanyPartitionVault implements MetaAdsControlledWriteVault{
  #delegate:{versionId:string;vault:Promise<DelegateVault>}|null=null;
  constructor(readonly database:ApplicationDatabase,readonly binding:StudentMetaAdsBinding,
    readonly vaultFor:(current:StudentMetaAdsBinding)=>Promise<DelegateVault>){}

  private async current():Promise<DelegateVault|null>{
    const current=await currentStudentMetaAdsBinding(this.database);
    if(!current||current.workspaceId!==this.binding.workspaceId||current.companyId!==this.binding.companyId)return null;
    if(this.#delegate?.versionId!==current.activeVersionId){
      const vault=this.vaultFor(current).then(value=>{
        if(value.binding.workspaceId!==current.workspaceId||value.binding.companyId!==current.companyId
          ||value.binding.activeVersionId!==current.activeVersionId)throw new Error('STUDENT_META_WRITE_VAULT_BINDING_MISMATCH');
        return value;});
      this.#delegate={versionId:current.activeVersionId,vault};
      vault.catch(()=>{if(this.#delegate?.vault===vault)this.#delegate=null;});
    }
    return this.#delegate.vault;
  }

  async status(){
    const vault=await this.current();if(!vault)return {configured:false,state:'OFF' as const,activeBrainVerified:false};
    const value=await vault.status();
    return {configured:value.configured,state:value.state,activeBrainVerified:value.activeBrainVerified};
  }

  async readConfiguration(){
    const vault=await this.current();if(!vault)throw new Error('OWNER_META_ADS_VAULT_NOT_CONFIGURED');
    const value=await vault.readConfiguration();
    if(typeof value.expectedCurrency!=='string')throw new Error('OWNER_META_ADS_VAULT_NOT_CONFIGURED');
    return {...value,expectedCurrency:value.expectedCurrency};
  }

  async withToken<T>(scope:MetaCredentialScope,use:(token:string)=>Promise<T>):Promise<T>{
    const vault=await this.current();if(!vault||scope.workspaceId!==this.binding.workspaceId)throw new Error('OWNER_META_ADS_ACCOUNT_INACCESSIBLE');
    return vault.withToken(scope,use);
  }
}
