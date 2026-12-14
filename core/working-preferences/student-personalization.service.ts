import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {ApplicationDatabase} from '../../database/database.js';
import {DeploymentConfigurationService} from '../deployment-config/configuration.js';
import {StudentAgentIds,STUDENT_MODEL_CATALOG,studentDefaultModel,studentScopedModelEnvironment,type StudentAgentId} from '../provider-connection/student-model-catalog.js';
import {HabitSchema,HabitValues,StudentPersonalizationSchema} from './student-personalization.schema.js';
import {classifyEmployeeCoaching,type HabitKey} from './employee-coaching-policy.js';

export class StudentPersonalizationService {
  constructor(readonly db:ApplicationDatabase){}
  async snapshot(){const config=await new DeploymentConfigurationService(this.db).snapshot();return {...config,personalization:config.content.studentPersonalization};}
  async #workspace(){const id=(await this.db.query<{id:string}>('SELECT id FROM meta_workspaces WHERE deployment_default=true')).rows[0]?.id;if(!id)throw new Error('STUDENT_WORKSPACE_REQUIRED');return id;}
  async view(){const snapshot=await this.snapshot(),workspace=await this.#workspace();if(snapshot.personalization.workspaceId&&snapshot.personalization.workspaceId!==workspace)throw new Error('PERSONALIZATION_WORKSPACE_MISMATCH');return snapshot;}
  async #mutate(expectedRevision:number,change:(value:z.infer<typeof StudentPersonalizationSchema>)=>void){
    const workspaceId=await this.#workspace(),snapshot=await this.snapshot();if(snapshot.revision!==expectedRevision)throw new Error('PERSONALIZATION_REVISION_CONFLICT');
    const value=structuredClone(snapshot.personalization);if(value.workspaceId&&value.workspaceId!==workspaceId)throw new Error('PERSONALIZATION_WORKSPACE_MISMATCH');
    value.workspaceId=workspaceId;change(value);StudentPersonalizationSchema.parse(value);
    const result=await this.db.query<{revision:number}>(`UPDATE deployment_configuration SET content=jsonb_set(content,'{studentPersonalization}',$1::jsonb),revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE singleton=true AND revision=$2 RETURNING revision`,[JSON.stringify(value),expectedRevision]);
    if(!result.rows[0])throw new Error('PERSONALIZATION_REVISION_CONFLICT');return {revision:result.rows[0].revision,personalization:value};
  }
  async model(agentId:StudentAgentId){z.enum(StudentAgentIds).parse(agentId);const s=await this.snapshot(),id=await this.#workspace();if(s.personalization.workspaceId&&s.personalization.workspaceId!==id)throw new Error('PERSONALIZATION_WORKSPACE_MISMATCH');
    return s.personalization.models.find(m=>m.agentId===agentId)?.modelId??studentDefaultModel(agentId);}
  async environment(agentId:StudentAgentId,environment:Readonly<Record<string,string|undefined>>){return studentScopedModelEnvironment(environment,await this.model(agentId));}
  async chooseModel(input:{agentId:StudentAgentId;modelId:string;expectedRevision:number;acceptedCostNotice:boolean}){
    z.enum(StudentAgentIds).parse(input.agentId);if(input.acceptedCostNotice!==true||!STUDENT_MODEL_CATALOG.some(m=>m.id===input.modelId))throw new Error('MODEL_SELECTION_REQUIRES_COST_ACKNOWLEDGEMENT');
    return this.#mutate(input.expectedRevision,value=>{value.models=value.models.filter(m=>m.agentId!==input.agentId);value.models.push({agentId:input.agentId,modelId:input.modelId,acceptedCostNotice:true,updatedAt:new Date().toISOString()});});
  }
  async restoreModels(expectedRevision:number){return this.#mutate(expectedRevision,value=>{value.models=[];});}
  async memories(agentId:string){const s=await this.snapshot();HabitSchema.shape.agentId.parse(agentId);const id=await this.#workspace();if(s.personalization.workspaceId&&s.personalization.workspaceId!==id)throw new Error('PERSONALIZATION_WORKSPACE_MISMATCH');return s.personalization.habits.filter(h=>h.agentId===agentId);}
  async relevant(agentId:string,question:string){const records=(await this.memories(agentId)).filter(h=>h.status==='ACTIVE');
    return records.filter(h=>['responseLength','recommendationCount','language','tone'].includes(h.key)||h.key==='creativeVariants'&&/创意|脚本|文案|idea|script|copy|version/i.test(question)||h.key==='format'&&/分析|数据|方案|报告|analysis|data|report|plan/i.test(question)).slice(0,6).map(({key,value,version,id})=>({id,key,value,version}));}
  async teach(agentId:string,message:string,sourceMessageId:string){const policy=classifyEmployeeCoaching(message);HabitSchema.shape.agentId.parse(agentId);
    if(policy.kind!=='ROUTINE_DURABLE')return {...policy,saved:false};const snapshot=await this.snapshot();
    await this.#mutate(snapshot.revision,value=>{for(const h of policy.habits){const old=value.habits.find(m=>m.agentId===agentId&&m.key===h.key);if(old){old.value=h.value;old.status='ACTIVE';old.version++;old.sourceMessageId=sourceMessageId;old.updatedAt=new Date().toISOString();}else value.habits.push({id:randomUUID(),agentId:agentId as any,...h,status:'ACTIVE',version:1,sourceMessageId,updatedAt:new Date().toISOString()});}});
    return {...policy,saved:true};
  }
  async editMemory(input:{agentId:string;id:string;expectedRevision:number;value?:string;deleted?:boolean}){
    return this.#mutate(input.expectedRevision,data=>{const row=data.habits.find(h=>h.id===input.id&&h.agentId===input.agentId);if(!row)throw new Error('EMPLOYEE_MEMORY_NOT_FOUND');
      if(input.deleted)row.status='DELETED';else {if(!input.value||!(HabitValues[row.key] as readonly string[]).includes(input.value))throw new Error('EMPLOYEE_MEMORY_VALUE_INVALID');row.value=input.value;row.status='ACTIVE';}row.version++;row.updatedAt=new Date().toISOString();});
  }
}
