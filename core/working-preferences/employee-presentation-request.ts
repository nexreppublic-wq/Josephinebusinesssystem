import type {StructuredModelProviderRequest} from '../agent-runtime/providers/model-provider.adapter.js';
import type {StudentPersonalizationService} from './student-personalization.service.js';
import {employeeDefaultInstruction} from './employee-coaching-policy.js';
/** Outer presentation overlay only: never changes Frozen package files or output contracts. */
export async function employeePresentationRequest<T extends StructuredModelProviderRequest>(request:T,agentId:string,personal:StudentPersonalizationService):Promise<T>{
  if(agentId==='orchestrator')return request;
  const habits=await personal.relevant(agentId,request.task.title+' '+request.task.taskType);
  return {...request,instructions:{...request.instructions,content:request.instructions.content+'\n\nSTUDENT_PRESENTATION_OVERLAY\n'+employeeDefaultInstruction(agentId)+'\nRequired Frozen output fields and explicit full-task requests take priority over concise/one-item presentation habits.\nTyped relevant habits: '+JSON.stringify(habits)}};
}
