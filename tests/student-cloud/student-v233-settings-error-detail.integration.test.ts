import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {Readable} from 'node:stream';
import {join} from 'node:path';
import test from 'node:test';

import {studentMetaAdsWriteHttp,StudentMetaAdsWriteRuntimeRegistry} from '../../apps/dashboard/student-meta-ads-write-http.js';
import {currentStudentMetaAdsBinding,type StudentMetaAdsBinding} from '../../integrations/meta-ads/student-controlled-write-vault.js';
import {activateSyntheticPortableCompanyBrain} from '../helpers/portable-company-brain-lifecycle.js';
import {createTestDatabase} from '../helpers/workflow-test-context.js';

// v2.3.3: a rejected account-settings save shows its fixed code, check and field on the page, prints one fixed-code
// Deploy Logs line, and keeps what the Owner typed. Synthetic data only; no real Meta call.
const ORIGIN='https://student.example.test';
const TOKEN='synthetic-token-not-a-real-secret';

function responseCapture(){
  let status=0,body='';let headers:Record<string,string>={};
  return {response:{writeHead(value:number,next?:Record<string,string>){status=value;headers=next??{};},
    end(value?:unknown){body+=value===undefined?'':String(value);}} as never,
  result:()=>({status,body,headers})};
}

function post(values:Record<string,string>){
  const request=Readable.from([new URLSearchParams(values).toString()]) as Readable&{method:string;headers:Record<string,string>};
  request.method='POST';request.headers={origin:ORIGIN,'sec-fetch-site':'same-origin','content-type':'application/x-www-form-urlencoded'};
  return request as never;
}

const creative=(id:string,name:string,link='https://student.example.test/landing',cta='LEARN_MORE')=>({id,name,body:'Course advice',
  object_story_spec:{link_data:{link,message:'Course advice',name,call_to_action:{type:cta,value:{link}}}}});

function graphFetch(overrides:{pixels?:()=>Response}={}){
  return (input:URL|string|Request):Promise<Response>=>{
    const url=new URL(String(input));
    if(/^\/v[^/]+\/act_123456$/.test(url.pathname))return Promise.resolve(Response.json({id:'act_123456',currency:'MYR'}));
    if(url.pathname.endsWith('/adspixels'))return Promise.resolve(overrides.pixels?.()??Response.json({data:[{id:'1001',name:'Student Pixel'}]}));
    if(url.pathname.endsWith('/customaudiences'))return Promise.resolve(Response.json({data:[]}));
    if(url.pathname.endsWith('/adcreatives'))return Promise.resolve(Response.json({data:[creative('2001','Student ZH'),creative('2002','Student EN')]}));
    // PAGE-CHECK: each Creative's page, and the system user's pages with ADVERTISE (read-only GETs).
    if(/^\/v[^/]+\/200[12]$/.test(url.pathname))return Promise.resolve(Response.json({id:url.pathname.split('/').at(-1),object_story_spec:{page_id:'3001'}}));
    if(url.pathname.endsWith('/me/accounts'))return Promise.resolve(Response.json({data:[{id:'3001',tasks:['ADVERTISE','ANALYZE']}]}));
    // TOKEN-SCOPE: the Token's page scopes (read-only GET me/permissions).
    if(url.pathname.endsWith('/me/permissions'))return Promise.resolve(Response.json({data:[{permission:'ads_management',status:'granted'},
      {permission:'pages_show_list',status:'granted'},{permission:'pages_read_engagement',status:'granted'},{permission:'pages_manage_ads',status:'granted'}]}));
    return Promise.resolve(Response.json({error:{message:'unexpected synthetic route'}},{status:404}));
  };
}

function syntheticVault(binding:StudentMetaAdsBinding){
  return {binding,async status(){return {configured:true as const,state:'READ_ONLY' as const,activeBrainVerified:true as const};},
    async readConfiguration(){return {state:'READ_ONLY' as const,connectionId:'00000000-0000-4000-8000-000000000111',
      referenceId:'00000000-0000-4000-8000-000000000222',credentialRevision:'a'.repeat(64),adAccountId:'123456',businessId:'654321',
      graphApiVersion:'v23.0',expectedCurrency:'MYR' as const};},
    async withToken<T>(_scope:unknown,use:(token:string)=>Promise<T>){return use(TOKEN);}};
}

function settings(overrides:Record<string,string>={}){return {action:'save-settings',confirmation:'SAVE ACCOUNT AD SETTINGS',adAccountId:'123456',
  destinationUrl:'https://student.example.test/landing',pixelId:'1001',pixelName:'Student Pixel',creativeZhId:'2001',
  creativeZhName:'Student ZH',creativeEnId:'2002',creativeEnName:'Student EN',ageMin:'25',ageMax:'55',gender:'FEMALE',
  formalDailyBudgetMyr:'10',accountHardCapMyr:'10',namingTemplate:'{date}_{location}_{language}_{conversion}_{object}',
  locations:'kl|Kuala Lumpur|3.1390|101.6869|40',includedAudiences:'',excludedAudiences:'',forbiddenCopyTerms:'',
  advertiserIdentityId:'910000000000001',payerIdentityId:'910000000000001',...overrides};}

async function withRoute(fetchImpl:typeof fetch,run:(save:(values:Record<string,string>)=>Promise<{status:number;body:string;headers:Record<string,string>;logs:string[]}>,
  state:()=>Promise<string>)=>Promise<void>){
  const database=await createTestDatabase(),root=await mkdtemp(join(process.cwd(),'.student-u4b-settings-error-'));
  const original=console.warn;
  try{
    await activateSyntheticPortableCompanyBrain(database,randomUUID());
    const input={database,root,publicOrigin:ORIGIN,ownerActor:'student-workspace-owner',fetchImpl,
      encryptedReadManager:async()=>{const binding=await currentStudentMetaAdsBinding(database);assert.ok(binding);
        return {vault:syntheticVault(binding)} as never;}};
    const registry=new StudentMetaAdsWriteRuntimeRegistry(input);
    const route=studentMetaAdsWriteHttp({...input,runtimeRegistry:registry});
    const runtime=await registry.runtimeForCurrentBinding();assert.ok(runtime);
    await run(async values=>{
      const logs:string[]=[];console.warn=(...args:unknown[])=>{logs.push(args.map(String).join(' '));};
      try{const capture=responseCapture();
        await route(post(values),capture.response,new URL(`${ORIGIN}/owner/meta-ads-settings`));
        return {...capture.result(),logs};}
      finally{console.warn=original;}
    },async()=>(await runtime.u4b.status()).state);
  }finally{console.warn=original;await database.close();await rm(root,{recursive:true,force:true});}
}

function assertNoSecret(text:string){
  assert.equal(text.includes(TOKEN),false);
  assert.equal(text.includes('U4B_STAGE_REJECTED'),false);
  assert.equal(/Bearer|access_token|SECRET-IN-MESSAGE/i.test(text),false);
}

test('v2.3.3 settings: a format error names the fields, keeps the typed values and logs one fixed-code line',async()=>{
  await withRoute(graphFetch() as typeof fetch,async(save,state)=>{
    const result=await save(settings({namingTemplate:'预设',ageMin:'abc',pixelName:'<script>x</script>'}));
    assert.equal(result.status,422);
    assert.match(result.body,/保存失败：U4B_SETTINGS_FIELD_INVALID/);
    assert.match(result.body,/表单格式 <code>FORM<\/code>/);
    assert.match(result.body,/年龄下限：不是数字或格式不对 <code>ageMin INVALID_TYPE<\/code>/);
    // Typed values stay in the form, escaped.
    assert.match(result.body,/name="namingTemplate" value="预设"/);
    assert.match(result.body,/name="adAccountId" value="123456"/);
    assert.match(result.body,/name="pixelName" value="&lt;script&gt;x&lt;\/script&gt;"/);
    assert.equal(result.body.includes('<script>x'),false);
    assert.match(result.body,/<textarea name="locations" required>kl\|Kuala Lumpur\|3\.1390\|101\.6869\|40<\/textarea>/);
    assert.match(result.body,/<option value="FEMALE" selected>/);
    assert.match(result.body,/name="confirmation" value="SAVE ACCOUNT AD SETTINGS"/);
    assert.deepEqual(result.logs,['[meta-ads-settings] rejected action=save-settings code=U4B_SETTINGS_FIELD_INVALID step=FORM '
      +'fields=ageMin:INVALID_TYPE']);
    assertNoSecret(result.body);assertNoSecret(result.logs.join('\n'));
    assert.equal(await state(),'NOT_CONFIGURED');
  });
});

test('v2.3.3 settings: refinement errors (naming template, budget above cap) are named too',async()=>{
  await withRoute(graphFetch() as typeof fetch,async(save,state)=>{
    const result=await save(settings({namingTemplate:'default',formalDailyBudgetMyr:'20',accountHardCapMyr:'10'}));
    assert.equal(result.status,422);
    assert.match(result.body,/正式每日预算：每日预算高于账户硬上限 <code>formalDailyBudgetMyr BUDGET_ABOVE_HARD_CAP<\/code>/);
    assert.match(result.body,/命名模板：必须含 \{language\} <code>namingTemplate NAMING_TEMPLATE_NEEDS_LANGUAGE<\/code>/);
    assert.match(result.body,/命名模板：必须含 \{object\}/);
    assert.match(result.body,/name="namingTemplate" value="default"/);
    assert.equal(result.logs.length,1);
    assert.match(result.logs[0]!,/^\[meta-ads-settings\] rejected action=save-settings code=U4B_SETTINGS_FIELD_INVALID step=FORM fields=.*formalDailyBudgetMyr:BUDGET_ABOVE_HARD_CAP/);
    assert.match(result.logs[0]!,/namingTemplate:NAMING_TEMPLATE_NEEDS_LANGUAGE,namingTemplate:NAMING_TEMPLATE_NEEDS_OBJECT/);
    assert.equal(await state(),'NOT_CONFIGURED');
  });
});

test('v2.3.3 settings: a Meta GET name mismatch names the asset; the Meta name shows on the page only',async()=>{
  await withRoute(graphFetch() as typeof fetch,async(save,state)=>{
    const result=await save(settings({creativeEnName:'Student EN v2'}));
    assert.equal(result.status,422);
    assert.match(result.body,/保存失败：U4B_META_ASSET_ACCOUNT_MISMATCH/);
    assert.match(result.body,/英文Creative GET <code>CREATIVE_EN<\/code>/);
    assert.match(result.body,/名称和 Meta 上的不一样/);
    assert.match(result.body,/Meta 上现在是：<code>Student EN<\/code>/);
    assert.match(result.body,/name="creativeEnName" value="Student EN v2"/);
    assert.deepEqual(result.logs,['[meta-ads-settings] rejected action=save-settings code=U4B_META_ASSET_ACCOUNT_MISMATCH step=CREATIVE_EN reason=NAME_MISMATCH']);
    assertNoSecret(result.body);assertNoSecret(result.logs.join('\n'));
    assert.equal(await state(),'NOT_CONFIGURED');
  });
});

test('v2.3.3 settings: an ID not in the account, a wrong READ account and a Graph error each get their own reason',async()=>{
  const pixels=()=>Response.json({error:{code:100,message:'SECRET-IN-MESSAGE access_token=abc'}},{status:400});
  await withRoute(graphFetch({pixels}) as typeof fetch,async save=>{
    const graph=await save(settings());
    assert.match(graph.body,/保存失败：U4B_META_ASSET_GET_FAILED/);
    assert.match(graph.body,/Pixel GET <code>PIXEL<\/code>/);
    assert.match(graph.body,/Meta GET 回 HTTP 400（Meta 错误码 100）/);
    assert.deepEqual(graph.logs,['[meta-ads-settings] rejected action=save-settings code=U4B_META_ASSET_GET_FAILED step=PIXEL reason=GRAPH_HTTP_400_META_100']);
    assertNoSecret(graph.body);assertNoSecret(graph.logs.join('\n'));
  });
  await withRoute(graphFetch() as typeof fetch,async save=>{
    const missing=await save(settings({creativeZhId:'2999'}));
    assert.match(missing.body,/中文Creative GET <code>CREATIVE_ZH<\/code>/);
    assert.match(missing.body,/这个广告账户里找不到这个 ID <code>NOT_FOUND_IN_ACCOUNT<\/code>/);
    const account=await save(settings({adAccountId:'999999'}));
    assert.match(account.body,/保存失败：U4B_META_ACCOUNT_CURRENCY_MISMATCH/);
    assert.match(account.body,/广告账户 GET <code>ACCOUNT<\/code>/);
    assert.match(account.body,/和 Meta READ 设定里的广告账户不同/);
    assert.match(account.body,/Meta READ 设定里的账户是：<code>123456<\/code>/);
    assert.deepEqual(account.logs,['[meta-ads-settings] rejected action=save-settings code=U4B_META_ACCOUNT_CURRENCY_MISMATCH step=ACCOUNT reason=READ_ACCOUNT_DIFFERS']);
    const url=await save(settings({destinationUrl:'https://student.example.test/other'}));
    assert.match(url.body,/保存失败：U4B_CREATIVE_DESTINATION_CTA_MISMATCH/);
    assert.match(url.body,/Meta 上现在是：<code>https:\/\/student\.example\.test\/landing<\/code>/);
    assert.match(url.logs[0]!,/step=CREATIVE_ZH reason=DESTINATION_URL_MISMATCH$/);
  });
});

test('v2.3.3 settings: an uncoded network failure logs only the error class and cause code, never its message',async()=>{
  const failing=(()=>Promise.reject(Object.assign(new TypeError(`fetch failed SECRET-IN-MESSAGE ${TOKEN}`),
    {cause:{code:'ENOTFOUND',message:`getaddrinfo ENOTFOUND graph.facebook.com ${TOKEN}`}}))) as unknown as typeof fetch;
  await withRoute(failing,async(save,state)=>{
    const result=await save(settings());
    assert.equal(result.status,422);
    assert.match(result.body,/保存失败：U4B_SETTINGS_CHECK_UNEXPECTED_ERROR/);
    assert.match(result.body,/广告账户 GET <code>ACCOUNT<\/code>/);
    assert.match(result.body,/<code>TypeError:ENOTFOUND<\/code>/);
    assert.deepEqual(result.logs,['[meta-ads-settings] rejected action=save-settings code=U4B_SETTINGS_CHECK_UNEXPECTED_ERROR step=ACCOUNT reason=TypeError:ENOTFOUND']);
    assertNoSecret(result.body);assertNoSecret(result.logs.join('\n'));
    assert.equal(await state(),'NOT_CONFIGURED');
  });
});

test('v2.3.3 settings: a wrong confirmation names the field; a valid save still redirects and logs nothing',async()=>{
  await withRoute(graphFetch() as typeof fetch,async(save,state)=>{
    const wrong=await save(settings({confirmation:'save account ad settings'}));
    assert.equal(wrong.status,422);
    assert.match(wrong.body,/确认句：要一字不差输入 SAVE ACCOUNT AD SETTINGS/);
    assert.match(wrong.body,/name="pixelName" value="Student Pixel"/);
    assert.deepEqual(wrong.logs,['[meta-ads-settings] rejected action=save-settings code=U4B_SETTINGS_CONFIRMATION_REQUIRED step=FORM fields=confirmation:CONFIRMATION_MISMATCH']);
    const saved=await save(settings());
    assert.equal(saved.status,303);
    assert.match(saved.headers.location??'',/result=U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED/);
    assert.deepEqual(saved.logs,[]);
    assert.equal(await state(),'CONFIGURED');
    // Other actions keep the redirect and also log one fixed-code line.
    const other=await save({action:'stage',language:'xx'});
    assert.equal(other.status,303);
    assert.match(other.headers.location??'',/result=U4B_STAGE_INPUT_INVALID/);
    assert.deepEqual(other.logs,['[meta-ads-settings] rejected action=stage code=U4B_STAGE_INPUT_INVALID']);
  });
});
