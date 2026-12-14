import {join} from 'node:path';
import type {ApplicationDatabase} from '../../database/database.js';
import type {RuntimeOperationScope} from '../../core/agent-runtime/operation-scope.js';
import type {CloudLicensePort} from '../../core/student-update/cloud-coordination.js';
import {StudentPersonalizationService} from '../../core/working-preferences/student-personalization.service.js';
import {OwnerActiveBrainWhatsAppSalesPort} from '../sales-consultant/owner-active-brain-whatsapp-sales-port.js';
import {OwnerAiDailyBudgetLedger} from './owner-ai-daily-budget.js';
import {ownerAiReplyNeedsApproval} from './owner-ai-auto-policy.js';
import {prepareOwnerDelivery} from './owner-delivery-composition.js';
export type StudentDeliveryConfiguration=Omit<Parameters<typeof prepareOwnerDelivery>[0],'database'> & {admission?:()=>Promise<void>};
/** Explicit licensed composition only. No environment discovery, connection
 * registration, schema install, fixture exception, activation or default send.
 * The host supplies authenticated workspace/company authority and secure config.
 */
export async function prepareStudentWhatsAppDelivery(database:ApplicationDatabase,configuration:StudentDeliveryConfiguration,
 license:CloudLicensePort,operationScope?:()=>RuntimeOperationScope){
 license.assertReady();
 const run=<T>(work:()=>Promise<T>)=>{license.assertReady();const admitted=async()=>{license.assertReady();await configuration.admission?.();return work();};return operationScope?operationScope().run(admitted):admitted();};
 let sales=configuration.salesPort;
 if(!sales){
  const usageRoot=configuration.environment.PROVIDER_USAGE_OUTBOX_ROOT?.trim();
  if(!usageRoot)throw Error('STUDENT_WHATSAPP_USAGE_ROOT_REQUIRED');
  const environment=await new StudentPersonalizationService(database).environment('sales-consultant',configuration.environment);
  const budget=new OwnerAiDailyBudgetLedger(join(usageRoot,'whatsapp-ai-daily-budget.json'));
  await budget.recover();
  sales=new OwnerActiveBrainWhatsAppSalesPort(database,configuration.ownerCompanyId,environment,budget);
 }
 const runtime=await prepareOwnerDelivery({...configuration,database,salesPort:sales,
  approvalGuard:configuration.approvalGuard??ownerAiReplyNeedsApproval,
  aiPreparationEnabled:()=>{license.assertReady();return configuration.aiPreparationEnabled();},
  outboundEnabled:()=>{license.assertReady();return configuration.outboundEnabled();}});
 const start=runtime.start.bind(runtime),once=runtime.runOnce.bind(runtime),dispatch=runtime.outbox.runOnce.bind(runtime.outbox),webhook=runtime.webhook.handle.bind(runtime.webhook);
 runtime.start=()=>run(start);runtime.runOnce=()=>run(once);runtime.outbox.runOnce=()=>run(dispatch);
 runtime.webhook.handle=(request,response)=>run(()=>webhook(request,response));
 return runtime;
}
