import test from 'node:test';
import assert from 'node:assert/strict';
import {OpenAIProviderError,OpenAIResponsesProviderAdapter,type ProviderFetch} from '../../core/agent-runtime/providers/openai-responses-provider.adapter.js';
import {createTestDatabase,createBaseWorkflow} from '../helpers/workflow-test-context.js';

const secret='offline-private-credential-never-persist';
const request={instructions:{content:'PRIVATE BUSINESS DATA'},task:{id:'fixture'},context:{}} as never;
const config={apiKey:secret,modelKey:'offline-model',structuredOutputName:'offline_v1',structuredOutputSchema:{type:'object'}};
function network(code:string,name='TypeError'):ProviderFetch {
  return async()=>{const cause=Object.assign(new Error(secret),{name:'SystemError',code,message:secret,stack:'private/storage/path'});
   throw Object.assign(new TypeError(secret+' Authorization PRIVATE BUSINESS DATA'),{
    name,code:'FETCH_FAILED',cause,headers:{authorization:secret},body:secret,
  });};
}
const cases:{name:string;fetch:ProviderFetch;category:string;status:number|null;cause:string|null}[]=[
  ...([401,429,500,400] as const).map(status=>({name:'HTTP '+status,
    fetch:async()=>new Response(JSON.stringify({error:{message:secret}}),{status}),
    category:status===401?'AUTHENTICATION_ERROR':status===429?'RATE_LIMIT':status===500?'PROVIDER_5XX':'PROVIDER_4XX',status,cause:null})),
  {name:'timeout',fetch:async()=>{throw new DOMException(secret,'AbortError');},category:'TIMEOUT',status:null,cause:null},
  {name:'connection',fetch:network('ECONNRESET'),category:'CONNECTION_ERROR',status:null,cause:'ECONNRESET'},
  {name:'connection refused',fetch:network('ECONNREFUSED'),category:'CONNECTION_ERROR',status:null,cause:'ECONNREFUSED'},
  {name:'DNS',fetch:network('ENOTFOUND'),category:'DNS_ERROR',status:null,cause:'ENOTFOUND'},
  {name:'DNS retryable',fetch:network('EAI_AGAIN'),category:'DNS_ERROR',status:null,cause:'EAI_AGAIN'},
  {name:'TLS',fetch:network('CERT_HAS_EXPIRED'),category:'TLS_ERROR',status:null,cause:'CERT_HAS_EXPIRED'},
  {name:'UND_ERR',fetch:network('UND_ERR_SOCKET'),category:'CONNECTION_ERROR',status:null,cause:'UND_ERR_SOCKET'},
  {name:'unknown safe code',fetch:network('EACCES'),category:'UNKNOWN_TRANSPORT_ERROR',status:null,cause:'EACCES'},
  {name:'unknown secret code',fetch:network(secret),category:'UNKNOWN_TRANSPORT_ERROR',status:null,cause:null},
];

test('Offline transport failures persist only safe diagnostics in existing Run details',async()=>{
 const db=await createTestDatabase();
 try {
  const base=await createBaseWorkflow(db);
  for(const c of cases){
   const campaign=await base.engine.createCampaign({companyBrainId:base.companyBrainId,name:'Offline '+c.name,objective:'Transport diagnostic fixture'});
   const f={engine:base.engine,marketingTaskId:await base.engine.createMarketingTask(campaign.campaignId)};let calls=0;
   const provider=new OpenAIResponsesProviderAdapter(config,async(...args)=>{calls++;return c.fetch(...args);});
   await assert.rejects(f.engine.runAgentTask(f.marketingTaskId,{agentId:'marketing-manager',run:async()=>provider.generateStructured(request) as never}));
   const run=(await db.query<any>('SELECT error FROM agent_runs WHERE task_id=$1',[f.marketingTaskId])).rows[0];
   const d=run.error.details.providerTransport;
   assert.ok(d,c.name);assert.equal(d.providerErrorCategory,c.category,c.name);
   assert.equal(d.httpStatus,c.status);assert.equal(d.causeCode,c.cause);
   if(c.cause!==null){
    assert.equal(d.errorName,'TypeError');assert.equal(d.errorType,'TypeError');
    assert.equal(d.networkErrorCode,'FETCH_FAILED');assert.equal(d.causeName,'SystemError');assert.equal(d.causeType,'Error');
   }
   assert.equal(d.provider,'openai');assert.equal(d.model,'offline-model');
   assert.equal(d.httpRequestAttempted,true);assert.equal(d.retryCount,0);assert.equal(calls,1);
   assert.equal(d.timeout,c.category==='TIMEOUT');assert.ok(d.requestDurationMs>=0);
   assert.equal(d.failureStage,c.status===null?'HTTP_REQUEST':'HTTP_RESPONSE');
   const serialized=JSON.stringify(run);
   for(const forbidden of [secret,'Authorization','PRIVATE BUSINESS DATA','private/storage/path'])assert.equal(serialized.includes(forbidden),false);
   assert.equal((await db.query('SELECT id FROM agent_outputs WHERE task_id=$1',[f.marketingTaskId])).rowCount,0);
  }
 }finally{await db.close();}
});

test('Pre-request serialization failure records NO HTTP attempt; secret model is redacted',async()=>{
 const provider=new OpenAIResponsesProviderAdapter({...config,modelKey:secret},async()=>{assert.fail('No fetch allowed');});
 const circular:any={};circular.self=circular;
 await assert.rejects(provider.generateStructured({...request as any,context:circular}),error=>{
  assert.ok(error instanceof OpenAIProviderError);
  const d=error.transportDiagnostics!;
  assert.equal(d.httpRequestAttempted,false);assert.equal(d.failureStage,'REQUEST_PREPARATION');
  assert.equal(d.model,'REDACTED');assert.equal(JSON.stringify(d).includes(secret),false);
  return true;
 });
});

test('HTTP rejection preserves only whitelisted provider error identity and correlation metadata',async()=>{
 const provider=new OpenAIResponsesProviderAdapter(config,async()=>new Response(JSON.stringify({error:{
  type:'invalid_request_error',code:'invalid_json_schema',param:'text.format.schema',
  message:'Invalid schema: additionalProperties must be false.',
 }}),{status:400,headers:{'x-request-id':'req_safe_123'}}));
 await assert.rejects(()=>provider.generateStructured(request),error=>{
  assert.ok(error instanceof OpenAIProviderError);const d=error.transportDiagnostics!;
  assert.equal(d.httpStatus,400);assert.equal(d.failureStage,'HTTP_RESPONSE');
  assert.equal(d.providerErrorType,'invalid_request_error');
  assert.equal(d.providerErrorCode,'invalid_json_schema');
  assert.equal(d.providerErrorParam,'text.format.schema');
  assert.equal(d.providerRequestId,'req_safe_123');
  assert.equal(d.sanitizedProviderMessage,'Invalid schema: additionalProperties must be false.');
  return true;
 });
});

test('provider diagnostics redact credentials, URLs and filesystem paths from provider messages',async()=>{
 const provider=new OpenAIResponsesProviderAdapter(config,async()=>new Response(JSON.stringify({error:{
  type:'invalid_request_error',code:'invalid_request',param:'input',
  message:`${secret} https://private.example C:\\private\\business.txt Bearer ${secret}`,
 }}),{status:400,headers:{'x-request-id':'req_safe_456'}}));
 await assert.rejects(()=>provider.generateStructured(request),error=>{
  assert.ok(error instanceof OpenAIProviderError);const serialized=JSON.stringify(error.transportDiagnostics);
  assert.equal(serialized.includes(secret),false);assert.equal(serialized.includes('private.example'),false);
  assert.equal(serialized.includes('C:\\private'),false);assert.equal(serialized.includes('Authorization'),false);
  return true;
 });
});
