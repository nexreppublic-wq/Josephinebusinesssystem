import type { ApplicationDatabase } from '../../database/database.js';
import { resolveAuthoritativeActiveCompanyBrain } from '../../core/company-brain/active-company-brain-resolver.js';
import { OwnerWhatsAppSalesPort } from '../sales-consultant/owner-whatsapp-sales-port.js';
import { OwnerWhatsAppRuntime } from './owner-runtime.js';
import type { WhatsAppChannelConfiguration } from './config.js';
import type {SalesProductionChannelPort} from '../sales-consultant/production-channel-port.js';
import type {WhatsAppHttpTransport} from './cloud-api-client.js';
import type {ReplyApprovalGuard} from './reply-policy.js';

/** Explicit composition, NOT an auto-start entrypoint. No credentials discovered,
 * no DB initialization/migration/upsert, no env boolean implicitly enables send.
 * An approved caller owns HTTP/worker drain and awaited database close.
 */
export async function prepareOwnerDelivery(input:{database:ApplicationDatabase;config:WhatsAppChannelConfiguration;
 connectionId:string;ownerCompanyId:string;ownerWorkspaceId:string;brainVersionId:string;
 environment:NodeJS.ProcessEnv;aiPreparationEnabled:()=>boolean;outboundEnabled:()=>boolean;
 recipientAllowed:(recipient:string)=>boolean;salesPort?:SalesProductionChannelPort;transport?:WhatsAppHttpTransport;approvalGuard?:ReplyApprovalGuard;
 humanOutboundEnabled?:()=>boolean;humanRecipientAllowed?:(recipient:string)=>boolean}){
 const {database,config}=input;
 const row=(await database.query<{companyId:string;app:string;business:string;waba:string;phone:string;url:string;state:string}>(`SELECT company_id AS "companyId",meta_app_id AS app,business_account_id AS business,waba_id AS waba,phone_number_id AS phone,webhook_public_url AS url,state FROM whatsapp_channel_connections WHERE id=$1`,[input.connectionId])).rows[0];
 if(!row||row.companyId!==input.ownerCompanyId||row.app!==config.metaAppId||row.business!==config.businessAccountId||row.waba!==config.wabaId||row.phone!==config.phoneNumberId||row.url!==config.webhookPublicUrl||row.state!=='CONNECTED')throw Error('OWNER_DELIVERY_NO_OVERWRITE_BINDING_REQUIRED');
 const brain=await resolveAuthoritativeActiveCompanyBrain(database);
 if(!brain||brain.companyId!==input.ownerCompanyId||brain.workspaceId!==input.ownerWorkspaceId||brain.versionId!==input.brainVersionId)throw Error('OWNER_DELIVERY_BRAIN_BINDING_MISMATCH');
 const schema=await database.query(`SELECT to_regclass('whatsapp_reply_policies') AS policy,to_regclass('whatsapp_reply_decisions') AS decisions,to_regclass('whatsapp_reply_policy_audit') AS audit`);
 if(Object.values(schema.rows[0]??{}).some(v=>!v))throw Error('OWNER_DELIVERY_OPTIONAL_SCHEMA_NOT_INSTALLED');
 return new OwnerWhatsAppRuntime(database,config,input.ownerCompanyId,input.connectionId,input.salesPort??new OwnerWhatsAppSalesPort(database,input.ownerCompanyId,input.environment),{
  outboundEnabled:input.outboundEnabled,recipientAllowed:input.recipientAllowed,replyPolicy:{aiPreparationEnabled:input.aiPreparationEnabled,...(input.approvalGuard?{approvalGuard:input.approvalGuard}:{})},
  ...(input.transport?{transport:input.transport}:{}),
  ...(input.humanOutboundEnabled?{humanOutboundEnabled:input.humanOutboundEnabled}:{}),
  ...(input.humanRecipientAllowed?{humanRecipientAllowed:input.humanRecipientAllowed}:{}),
 });
}
