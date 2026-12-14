import {z} from 'zod';
import {STUDENT_MODEL_CATALOG,StudentAgentIds} from '../provider-connection/student-model-catalog.js';
export const HabitKeySchema=z.enum(['responseLength','recommendationCount','creativeVariants','language','tone','format']);
export const HabitValues={responseLength:['concise','detailed'],recommendationCount:['one','many'],creativeVariants:['one','many'],language:['zh','en','mixed'],tone:['natural','friendly','professional'],format:['plain','table']} as const;
export const HabitSchema=z.object({id:z.uuid(),agentId:z.enum(['marketing-manager','brand-ambassador','ads-specialist','sales-consultant']),key:HabitKeySchema,value:z.string(),status:z.enum(['ACTIVE','DELETED']),version:z.number().int().positive(),sourceMessageId:z.string().max(100),updatedAt:z.iso.datetime()}).strict().superRefine((v,c)=>{if(!(HabitValues[v.key] as readonly string[]).includes(v.value))c.addIssue({code:'custom',message:'HABIT_VALUE_INVALID'});});
export const ModelChoiceSchema=z.object({agentId:z.enum(StudentAgentIds),modelId:z.string().refine(id=>STUDENT_MODEL_CATALOG.some(m=>m.id===id)),acceptedCostNotice:z.literal(true),updatedAt:z.iso.datetime()}).strict();
export const StudentPersonalizationSchema=z.object({schemaVersion:z.literal('1.0.0'),workspaceId:z.uuid().nullable(),habits:z.array(HabitSchema).max(100),models:z.array(ModelChoiceSchema).max(5)}).strict().superRefine((v,c)=>{
  if(new Set(v.models.map(m=>m.agentId)).size!==v.models.length||new Set(v.habits.map(m=>m.id)).size!==v.habits.length)c.addIssue({code:'custom',message:'PERSONALIZATION_DUPLICATE'});
});
export const EmptyStudentPersonalization={schemaVersion:'1.0.0' as const,workspaceId:null,habits:[],models:[]};
