import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import type {ApplicationDatabase} from '../../database/database.js';
import {AgentPackageLoader} from '../../core/agent-packages/agent-package-loader.js';
import {AgentInstructionComposer} from '../../core/agent-packages/instruction-composer.js';
import {EmployeeRuntimeProjectionBindingGate} from '../../core/company-brain/binding/employee-runtime-projection-binding-gate.js';
import {DeploymentConfigurationService} from '../../core/deployment-config/configuration.js';
import {loadOpenAIResponsesProviderConfig,OpenAIResponsesProviderAdapter} from '../../core/agent-runtime/providers/openai-responses-provider.adapter.js';
import {writeProviderUsageOutbox} from '../../core/usage/provider-usage.service.js';
import {AgentRuntimeContextV1Schema} from '../../core/context-builder/context.schema.js';
import {MarketingPerformanceAnalysisOutputV1Schema,type MarketingPerformanceAnalysisRecordV1} from '../../schemas/meta/v1/marketing-performance-analysis.schema.js';
import type {MetaPerformanceSnapshot} from '../../schemas/meta/v1/meta.schema.js';
import {MetaRepository} from './repository.js';
import {buildPerformanceReview} from './performance-review.js';
import {MetaBoundaryError} from './errors.js';

const projectRoot=fileURLToPath(new URL('../../',import.meta.url));
const finding={type:'object',additionalProperties:false,required:['title','explanation','evidence'],properties:{title:{type:'string',minLength:1,maxLength:180},explanation:{type:'string',minLength:1,maxLength:1200},evidence:{type:'array',maxItems:12,items:{type:'object',additionalProperties:false,required:['entityLevel','entityId','metric','value','provenance'],properties:{entityLevel:{type:'string',enum:['account','campaign','adset','ad']},entityId:{type:'string',pattern:'^\\d{1,40}$'},metric:{type:'string',maxLength:80},value:{type:['number','null'],minimum:0},provenance:{type:'string',enum:['META_RAW','DERIVED','UNAVAILABLE']}}}}}};
export const MARKETING_PERFORMANCE_ANALYSIS_PROVIDER_SCHEMA={type:'object',additionalProperties:false,required:['schemaVersion','analysisVersion','snapshotId','workingLanguage','overallStatus','summary','strongestSignals','weakSignals','validComparisons','recommendations','missingInformation','safety','sourceReferences'],properties:{
 schemaVersion:{type:'string',const:'1.0.0'},analysisVersion:{type:'integer',const:1},snapshotId:{type:'string',format:'uuid'},workingLanguage:{type:'string',enum:['zh','en']},overallStatus:{type:'string',enum:['STRONG','STABLE','NEEDS_ATTENTION','INSUFFICIENT_DATA']},summary:{type:'string',minLength:1,maxLength:2000},
 strongestSignals:{type:'array',maxItems:12,items:finding},weakSignals:{type:'array',maxItems:12,items:finding},
 validComparisons:{type:'array',maxItems:12,items:{type:'object',additionalProperties:false,required:['peerGroup','entityIds','explanation'],properties:{peerGroup:{type:'string',minLength:1,maxLength:180},entityIds:{type:'array',minItems:2,maxItems:30,items:{type:'string',pattern:'^\\d{1,40}$'}},explanation:{type:'string',minLength:1,maxLength:1200}}}},
 recommendations:{type:'array',maxItems:20,items:{type:'object',additionalProperties:false,required:['category','entityId','recommendation','humanDecisionRequired'],properties:{category:{type:'string',enum:['SCALE_CANDIDATE','OBSERVE','OPTIMIZE','REDUCE_CANDIDATE','PAUSE_CANDIDATE']},entityId:{type:['string','null'],pattern:'^\\d{1,40}$'},recommendation:{type:'string',minLength:1,maxLength:1200},humanDecisionRequired:{type:'boolean',const:true}}}},
 missingInformation:{type:'array',maxItems:20,items:{type:'string',minLength:1,maxLength:300}},safety:{type:'object',additionalProperties:false,required:['leadsUnavailable','cplUnavailable','metaActionsExecuted'],properties:{leadsUnavailable:{type:'boolean'},cplUnavailable:{type:'boolean'},metaActionsExecuted:{type:'boolean',const:false}}},
 sourceReferences:{type:'array',minItems:3,maxItems:20,items:{type:'object',additionalProperties:false,required:['kind','reference'],properties:{kind:{type:'string',enum:['SNAPSHOT','COMPANY_BRAIN','DETERMINISTIC_REVIEW']},reference:{type:'string',minLength:1,maxLength:180}}}}
}} as Record<string,unknown>;

function minimalSnapshot(snapshot:MetaPerformanceSnapshot){return {snapshotId:snapshot.snapshotId,dateRange:snapshot.dateRange,currency:snapshot.entities[0]?.currency??null,accountTimezone:snapshot.accountTimezone,entities:snapshot.entities.map(e=>({level:e.level,id:e.id,name:e.name,objective:e.objective,campaignId:e.campaignId,adSetId:e.adSetId,status:e.effectiveStatus??e.status,metrics:e.metrics,actions:e.actions}))};}

export class MarketingPerformanceAnalysisService{
 constructor(readonly database:ApplicationDatabase,readonly repository:MetaRepository=new MetaRepository(database),readonly environment:Readonly<Record<string,string|undefined>>=process.env){}
 async analyze(workspaceId:string,snapshotId:string){
  const connection=await this.repository.connection(workspaceId);if(!connection)throw new MetaBoundaryError('NOT_CONNECTED');
  const snapshot=(await this.repository.snapshots(workspaceId,connection.connectionId)).find(s=>s.snapshotId===snapshotId);if(!snapshot)throw new MetaBoundaryError('NO_DATA');
  const brainRow=(await this.database.query<{id:string}>('SELECT id FROM company_brains LIMIT 1')).rows[0];if(!brainRow)throw new MetaBoundaryError('INVALID_INPUT');
  const brainBinding=await new EmployeeRuntimeProjectionBindingGate(this.database).bind('marketing-manager',brainRow.id);const settings=await new DeploymentConfigurationService(this.database).get();
  const workingLanguage=settings.language.aiWorking==='AUTO'?settings.language.interface:settings.language.aiWorking;
  const packageValue=await new AgentPackageLoader(projectRoot,[this.environment.AI_PROVIDER_API_KEY,this.environment.OPENAI_API_KEY].filter((v):v is string=>Boolean(v))).load('agents/marketing-manager');
  if(!packageValue.readyForRuntime)throw new MetaBoundaryError('INVALID_INPUT');
  const baseInstructions=new AgentInstructionComposer().compose(packageValue);const analysisId=randomUUID();const review=buildPerformanceReview(snapshot);const currency=snapshot.entities[0]?.currency??settings.business.currency;
  const context=AgentRuntimeContextV1Schema.parse({schemaVersion:'1.0.0',agentId:'marketing-manager',deployment:{workingLanguage,languageSource:'DEPLOYMENT_SETTING',businessCurrency:settings.business.currency,adsCurrency:currency,adsCurrencySource:currency===settings.business.currency?'BUSINESS_SETTING':'META_ACCOUNT',currencyMismatch:currency!==settings.business.currency,providerBillingCurrency:'USD'},companyBrain:{id:brainBinding.companyBrain.companyId,versionId:brainBinding.companyBrain.activeBrainVersionId,versionNumber:brainBinding.companyBrain.runtimeVersion,activeDigest:brainBinding.companyBrain.activeBrainDigest,projectionDigest:brainBinding.projectionDigest,runtimeBinding:brainBinding},agentPackage:{packageVersion:packageValue.manifest.packageVersion,packagePath:packageValue.packagePath},campaign:{id:snapshot.snapshotId,name:'Meta Performance Snapshot',objective:'Analyze current Meta advertising performance without executing external actions.'},task:{id:analysisId,title:'Marketing Performance Analysis',input:{snapshot:minimalSnapshot(snapshot),deterministicReview:review}},approvedUpstreamOutputs:[],revision:{previousOutput:null,humanFeedback:null}});
  const config=loadOpenAIResponsesProviderConfig('marketing_performance_analysis_v1',MARKETING_PERFORMANCE_ANALYSIS_PROVIDER_SCHEMA,this.environment);const provider=new OpenAIResponsesProviderAdapter({...config,usageSink:writeProviderUsageOutbox,usageExecutionContext:{category:'preview',purpose:'human-requested-marketing-performance-analysis'}});
  const instructionSuffix=`\n\nPERFORMANCE ANALYSIS MODE\nAnalyze only the supplied current Meta snapshot and deterministic review. Human-facing business content must use ${workingLanguage==='zh'?'Chinese':'English'}. Never invent Leads or CPL. Messaging actions are Results, not verified Leads. Compare only entities in the supplied valid peer groups. Never claim that Meta was changed. All recommendations require Human decision. Return the exact Marketing Performance Analysis V1 JSON contract.`;
  await new EmployeeRuntimeProjectionBindingGate(this.database).bind('marketing-manager',brainRow.id,brainBinding.projection);
  const raw=await provider.generateStructured({agentPackage:packageValue,instructions:{...baseInstructions,content:baseInstructions.content+instructionSuffix},task:{id:analysisId,title:'Marketing Performance Analysis',taskType:'marketing-performance-analysis'},context});
  const output=MarketingPerformanceAnalysisOutputV1Schema.parse(raw);if(output.snapshotId!==snapshot.snapshotId||output.workingLanguage!==workingLanguage||output.safety.metaActionsExecuted)throw new MetaBoundaryError('READ_FAILED');
  const leadUnavailable=snapshot.entities.every(e=>e.metrics.leads.value===null),cplUnavailable=snapshot.entities.every(e=>e.metrics.cpl.value===null);if(output.safety.leadsUnavailable!==leadUnavailable||output.safety.cplUnavailable!==cplUnavailable)throw new MetaBoundaryError('READ_FAILED');
  const record:MarketingPerformanceAnalysisRecordV1={schemaVersion:'1.0.0',analysisId,snapshotId:snapshot.snapshotId,workspaceId,connectionId:connection.connectionId,createdAt:new Date().toISOString(),provider:provider.providerKey,model:provider.lastResponseMetrics?.model??provider.modelKey,usageCallKey:provider.lastUsageRecord?.callKey??null,output};
  await this.repository.saveAnalysis(record);return record;
 }
}
