import {createHash,randomUUID} from 'node:crypto';
import type {ApplicationDatabase} from '../../database/database.js';
import type {CloudLicensePort} from '../../core/student-update/cloud-coordination.js';
import type {RuntimeOperationScope} from '../../core/agent-runtime/operation-scope.js';
import {resolveAuthoritativeActiveCompanyBrain} from '../../core/company-brain/active-company-brain-resolver.js';
import {loadWhatsAppChannelConfiguration} from './config.js';
import {prepareStudentWhatsAppDelivery,type StudentDeliveryConfiguration} from './student-delivery.js';
import type {OwnerWhatsAppRuntime} from './owner-runtime.js';
import {z} from 'zod';

export const StudentWhatsAppSetup=z.object({expectedRevision:z.number().int().nonnegative(),mode:z.enum(['PURE_CLOUD','COEXISTENCE']),connectionId:z.uuid().optional(),confirmedCloudApi:z.boolean(),allowOutbound:z.boolean(),allowAI:z.boolean()}).strict();
type Binding={connectionId:string;companyId:string;workspaceId:string;brainVersionId:string;configDigest:string;revision:number;enabled:boolean;allowOutbound:boolean;allowAI:boolean};
const select=`SELECT connection_id::text AS "connectionId",company_id AS "companyId",workspace_id::text AS "workspaceId",brain_version_id::text AS "brainVersionId",config_digest AS "configDigest",revision,enabled,allow_outbound AS "allowOutbound",allow_ai AS "allowAI" FROM student_whatsapp_installation WHERE singleton=true`;
/** One student-owned deployment, one explicitly approved connection. No credential
 * discovery, remote validation, automatic License activation or default sending. */
export class StudentWhatsAppInstallation {
 runtime:OwnerWhatsAppRuntime|undefined;
 private revision=0;
 private busy=false;
 private revoked=false;
 constructor(readonly database:ApplicationDatabase,readonly license:CloudLicensePort,readonly environment:NodeJS.ProcessEnv,readonly operationScope?:()=>RuntimeOperationScope,readonly testPorts:Pick<StudentDeliveryConfiguration,'salesPort'|'transport'>={},readonly localAdmission:()=>Promise<void>=async()=>{}){}
 private assertAllowed(){this.license.assertReady();(this.license as CloudLicensePort & {assertDispatchReady?:()=>void}).assertDispatchReady?.();}
 private run<T>(work:()=>Promise<T>){this.assertAllowed();const admitted=async()=>{await this.localAdmission();return work();};return this.operationScope?this.operationScope().run(admitted):admitted();}
 private config(){const result=loadWhatsAppChannelConfiguration(this.environment);if(!result.config)throw Error('STUDENT_WHATSAPP_SECURE_CONFIGURATION_REQUIRED');if(this.environment.PREVIEW_PUBLIC_ORIGIN&&result.config.webhookPublicUrl!==this.environment.PREVIEW_PUBLIC_ORIGIN+'/webhooks/whatsapp')throw Error('STUDENT_WHATSAPP_PUBLIC_ORIGIN_MISMATCH');return result.config;}
 private digest(){return createHash('sha256').update(JSON.stringify(this.config())).digest('hex');}
 async binding(){return (await this.database.query<Binding>(select)).rows[0];}
 async authority(binding:Binding){
  this.assertAllowed();if(this.revoked)throw Error('STUDENT_WHATSAPP_BINDING_REVOKED');await this.localAdmission();
  const brain=await resolveAuthoritativeActiveCompanyBrain(this.database,{includeContent:false});
  if(!brain||brain.source!=='PORTABLE_WORKSPACE_ACTIVATION'||brain.companyId!==binding.companyId||brain.workspaceId!==binding.workspaceId||brain.versionId!==binding.brainVersionId)throw Error('STUDENT_WHATSAPP_AUTHORITATIVE_BRAIN_CHANGED');
  if(this.digest()!==binding.configDigest)throw Error('STUDENT_WHATSAPP_CREDENTIAL_OR_CONFIGURATION_CHANGED');
  const c=this.config(),row=(await this.database.query<{company_id:string;state:string;meta_app_id:string;business_account_id:string;waba_id:string;phone_number_id:string;webhook_public_url:string}>('SELECT company_id,state,meta_app_id,business_account_id,waba_id,phone_number_id,webhook_public_url FROM whatsapp_channel_connections WHERE id=$1',[binding.connectionId])).rows[0];
  if(!row||row.company_id!==binding.companyId||row.state!=='CONNECTED'||row.meta_app_id!==c.metaAppId||row.business_account_id!==c.businessAccountId||row.waba_id!==c.wabaId||row.phone_number_id!==c.phoneNumberId||row.webhook_public_url!==c.webhookPublicUrl)throw Error('STUDENT_WHATSAPP_CONNECTION_CHANGED');
  const current=await this.binding();if(!current?.enabled||current.revision!==binding.revision)throw Error('STUDENT_WHATSAPP_BINDING_REVOKED');
 }
 async initialize(){
  // No binding means disconnected, not an implicit connection or business-data seed.
  const binding=await this.binding();if(!binding?.enabled)return;
  if(this.environment.STUDENT_WHATSAPP_ENABLED!=='true')return;
  await this.run(async()=>{
   await this.authority(binding);const configuration=this.config();
   const candidate=await prepareStudentWhatsAppDelivery(this.database,{config:configuration,connectionId:binding.connectionId,ownerCompanyId:binding.companyId,ownerWorkspaceId:binding.workspaceId,brainVersionId:binding.brainVersionId,environment:this.environment,
    admission:()=>this.authority(binding),
    aiPreparationEnabled:()=>{this.assertAllowed();return !this.revoked&&binding.allowAI&&this.environment.STUDENT_WHATSAPP_AI_ENABLED==='true';},
    outboundEnabled:()=>{this.assertAllowed();return !this.revoked&&binding.allowOutbound&&this.environment.STUDENT_WHATSAPP_OUTBOUND_ENABLED==='true';},recipientAllowed:()=>binding.allowOutbound,...this.testPorts},this.license,this.operationScope);
   this.runtime=candidate;this.revision=binding.revision;
  });
 }
 async start(){await this.runtime?.start();}
 async stop(){await this.runtime?.stop();}
 async assertRuntime(){const b=await this.binding();if(!b||!this.runtime||b.revision!==this.revision)throw Error('STUDENT_WHATSAPP_NOT_CONNECTED');await this.authority(b);}
 async status(){const b=await this.binding();return {configured:!!b,revision:b?.revision??0,enabled:b?.enabled??false,running:!!this.runtime,revokedInThisProcess:this.revoked,externalConnectivity:'NOT_VERIFIED',outboundEnabled:!!b?.allowOutbound&&this.environment.STUDENT_WHATSAPP_OUTBOUND_ENABLED==='true',aiEnabled:!!b?.allowAI&&this.environment.STUDENT_WHATSAPP_AI_ENABLED==='true'};}
 async configure(value:unknown){
  const input=StudentWhatsAppSetup.parse(value);
  if(this.busy)throw Error('STUDENT_WHATSAPP_CONFIGURATION_BUSY');this.busy=true;
  try{return await this.run(async()=>{
   if(this.runtime)throw Error('STUDENT_WHATSAPP_STOP_BEFORE_REBIND');
   if(this.environment.STUDENT_WHATSAPP_ENABLED!=='true')throw Error('STUDENT_WHATSAPP_HOST_OPT_IN_REQUIRED');
   const config=this.config(),brain=await resolveAuthoritativeActiveCompanyBrain(this.database,{includeContent:false});
   if(!brain||!brain.workspaceId||brain.source!=='PORTABLE_WORKSPACE_ACTIVATION')throw Error('STUDENT_WHATSAPP_REVIEWED_PORTABLE_BRAIN_REQUIRED');
   if(input.mode==='PURE_CLOUD'&&!input.confirmedCloudApi)throw Error('STUDENT_WHATSAPP_CLOUD_ATTESTATION_REQUIRED');
   await this.database.transaction(async tx=>{
    // Serialize first registration as well as rebind/revoke across processes.
    await tx.exec('LOCK TABLE student_whatsapp_installation IN EXCLUSIVE MODE');
    const old=(await tx.query<Binding>(select)).rows[0];if((old?.revision??0)!==input.expectedRevision)throw Error('STUDENT_WHATSAPP_STALE_REVISION');
    const id=old?.connectionId??input.connectionId??randomUUID();
    if(old&&input.connectionId&&old.connectionId!==input.connectionId)throw Error('STUDENT_WHATSAPP_CONNECTION_REPLACEMENT_FORBIDDEN');
    const row=(await tx.query<{company_id:string;meta_app_id:string;business_account_id:string;waba_id:string;phone_number_id:string;webhook_public_url:string;transport_mode:string;state:string}>(`SELECT * FROM whatsapp_channel_connections WHERE id=$1 FOR UPDATE`,[id])).rows[0];
    if(row){if(row.company_id!==brain.companyId||row.meta_app_id!==config.metaAppId||row.business_account_id!==config.businessAccountId||row.waba_id!==config.wabaId||row.phone_number_id!==config.phoneNumberId||row.webhook_public_url!==config.webhookPublicUrl||row.transport_mode!==input.mode||row.state!=='CONNECTED')throw Error('STUDENT_WHATSAPP_EXISTING_CONNECTION_MISMATCH');}
    else{
     if(input.mode!=='PURE_CLOUD'||input.connectionId)throw Error('STUDENT_WHATSAPP_EXISTING_COEXISTENCE_PROOF_REQUIRED');
     await tx.query(`INSERT INTO whatsapp_channel_connections(id,company_id,meta_app_id,business_account_id,waba_id,phone_number_id,webhook_public_url,state,transport_mode,cloud_api_confirmed_at,cloud_api_confirmation_reference,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'CONNECTED','PURE_CLOUD',NOW(),'authenticated-student-owner',NOW(),NOW())`,[id,brain.companyId,config.metaAppId,config.businessAccountId,config.wabaId,config.phoneNumberId,config.webhookPublicUrl]);
    }
    await tx.query(`INSERT INTO student_whatsapp_installation(singleton,connection_id,company_id,workspace_id,brain_version_id,config_digest,revision,enabled,allow_outbound,allow_ai,updated_at) VALUES(true,$1,$2,$3,$4,$5,$6,true,$7,$8,NOW()) ON CONFLICT(singleton) DO UPDATE SET company_id=EXCLUDED.company_id,workspace_id=EXCLUDED.workspace_id,brain_version_id=EXCLUDED.brain_version_id,config_digest=EXCLUDED.config_digest,revision=EXCLUDED.revision,enabled=true,allow_outbound=EXCLUDED.allow_outbound,allow_ai=EXCLUDED.allow_ai,updated_at=NOW()`,[id,brain.companyId,brain.workspaceId,brain.versionId,this.digest(),input.expectedRevision+1,input.allowOutbound,input.allowAI]);
   });
   this.revoked=false;await this.initialize();await this.start();return this.status();
  });}finally{this.busy=false;}
 }
 async disable(expectedRevision:number){return this.run(async()=>{
  this.revoked=true;
  const changed=await this.database.query(`UPDATE student_whatsapp_installation SET enabled=false,allow_outbound=false,allow_ai=false,revision=revision+1,updated_at=NOW() WHERE singleton=true AND revision=$1 RETURNING revision`,[expectedRevision]);
  if(!changed.rowCount)throw Error('STUDENT_WHATSAPP_STALE_REVISION');await this.stop();this.runtime=undefined;return this.status();
 });}
}
