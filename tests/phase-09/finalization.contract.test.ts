import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { DeploymentConfigurationService,DeploymentConfigurationV1Schema,PortableConfigurationDefaults,budgetState,resolveAdsCurrency } from "../../core/deployment-config/configuration.js";
import { DevelopmentCleanupService } from "../../core/deployment-config/development-cleanup.js";
import { resolveWorkingLanguage,explicitWorkingLanguage } from "../../core/deployment-config/working-language.js";
import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { createDashboardServer } from "../../apps/dashboard/server.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { createBaseWorkflow,createTestDatabase } from "../helpers/workflow-test-context.js";
import { settingsMarkup } from "../../apps/dashboard/public/settings.js";

test("configuration is independent, editable, durable, and revision guarded",async()=>{
  const db=await createTestDatabase();try{
    const config=new DeploymentConfigurationService(db);await config.initializeCurrentDeployment();
    const before=await config.snapshot();const content=structuredClone(before.content);
    content.profile.displayName="Student Owner";content.branding.companyName="Independent Company";
    content.branding.systemName="Student AI Team";content.business.currency="SGD";content.language.interface="en";content.language.aiWorking="zh";
    content.usage.monthlyBudgetTarget=15;content.employees["marketing-manager"].displayName="Strategy Assistant";
    await config.save(content,before.revision);
    assert.deepEqual(await new DeploymentConfigurationService(db).get(),content);
    await assert.rejects(()=>config.save(before.content,before.revision),/Reload Settings/);
    const service=new DashboardDataService(db);const presentation=await service.config();
    assert.equal(presentation.productName,"Your Company Student AI Team");
    assert.equal(presentation.businessIdentity.provenance.companyName,"NEUTRAL_FALLBACK");
    assert.equal((await service.employees()).find(row=>row.agentId==="sales-consultant")?.state,"OPENAI_NOT_CONNECTED");
    const registry=await db.query<{display_name:string}>("SELECT display_name FROM agent_registry WHERE agent_id='marketing-manager'");
    assert.equal(registry.rows[0]?.display_name,"AI Marketing Manager");
  }finally{await db.close();}
});

test("profile/logo/employee photos validate raster signatures; secrets and identity writes rejected",async()=>{
  const db=await createTestDatabase();try{
    const config=new DeploymentConfigurationService(db);await config.initializeCurrentDeployment();const snapshot=await config.snapshot();
    const content=structuredClone(snapshot.content);const photo="data:image/jpeg;base64,"+Buffer.from([255,216,255,224,1,2,3]).toString("base64");
    content.profile.photo=photo;content.branding.logo=photo;content.employees["ads-specialist"].avatar=photo;
    await config.save(content,snapshot.revision);assert.equal((await config.get()).profile.photo,photo);
    assert.equal((await new DashboardDataService(db).config()).employeeAvatars["ads-specialist"],photo);
    for(const invalid of ["data:image/svg+xml;base64,PHN2Zz4=","https://example.com/photo.png","data:image/jpeg;base64,PHNjcmlwdD4=","data:image/jpeg;base64,"+"A".repeat(600001)]) {
      assert.equal(DeploymentConfigurationV1Schema.safeParse({...content,profile:{...content.profile,photo:invalid}}).success,false);
    }
    await assert.rejects(()=>config.save({...content,apiKey:"not-allowed"},snapshot.revision+1));
    await assert.rejects(()=>config.save({...content,profile:{...content.profile,displayName:"sk-"+"fixture_marker_123456"}},snapshot.revision+1));
    assert.equal(DeploymentConfigurationV1Schema.safeParse({...content,employees:{...content.employees,"sales-consultant":{avatar:"",displayName:"",status:"LIVE"}}}).success,false);
  }finally{await db.close();}
});

for(const [instruction,expected] of [["请用英文写","en"],["Generate this in Chinese","zh"],["Please write this in English","en"],["请用中文生成广告方案","zh"]] as const){
  test(`explicit language priority: ${instruction}`,()=>{
    assert.equal(explicitWorkingLanguage(instruction),expected);
    assert.equal(resolveWorkingLanguage({instruction,taskLanguage:expected==="zh"?"en":"zh",campaignLanguage:"en",defaultLanguage:"en",userRequest:"中文"}).language,expected);
  });
}
test("language resolves Task > Campaign > Setting > AUTO user language; never reads UI language",()=>{
  const base={instruction:"",defaultLanguage:"AUTO" as const,userRequest:"我要推广下个月的 Business System。"};
  assert.equal(resolveWorkingLanguage({...base,taskLanguage:"en",campaignLanguage:"zh"}).language,"en");
  assert.equal(resolveWorkingLanguage({...base,campaignLanguage:"en"}).language,"en");
  assert.equal(resolveWorkingLanguage({...base,defaultLanguage:"en"}).language,"en");
  assert.equal(resolveWorkingLanguage(base).language,"zh");
  assert.equal(resolveWorkingLanguage({...base,userRequest:"Create a campaign for next month's Business System."}).language,"en");
});
test("business ISO currency and Meta precedence do not convert Provider USD billing",()=>{
  assert.equal(PortableConfigurationDefaults.business.currency,"MYR");assert.equal(PortableConfigurationDefaults.usage.currency,"USD");
  assert.equal(resolveAdsCurrency("MYR").currency,"MYR");assert.equal(resolveAdsCurrency("MYR","SGD").currency,"SGD");
  assert.equal(resolveAdsCurrency("MYR","SGD").mismatch,true);assert.equal(resolveAdsCurrency("MYR","SGD").converted,false);
  assert.equal(DeploymentConfigurationV1Schema.safeParse({...PortableConfigurationDefaults,business:{currency:"RM"}}).success,false);
});
test("budget warns at 80%, exceeded at 100%, never blocks runtime or offers token balance",()=>{
  assert.equal(budgetState(15.99,20).status,"NORMAL");assert.equal(budgetState(16,20).status,"WARNING");
  assert.equal(budgetState(20,20).status,"EXCEEDED");assert.equal(budgetState(30,20).percentage,150);assert.equal(budgetState(30,20).hardLimit,false);
});

test("cleanup identify/preview is read-only; Human confirmation and classification are mandatory",async()=>{
  const db=await createTestDatabase();try{
    const base=await createBaseWorkflow(db);await db.query("UPDATE campaigns SET name='Development Runtime Safety Campaign' WHERE id=$1",[base.campaign.campaignId]);
    const cleanup=new DevelopmentCleanupService(db),preview=await cleanup.preview();
    assert.equal(preview.rows[0]?.classification,"UNCLASSIFIED");assert.equal(preview.rows[0]?.suggestedClassification,"DEVELOPMENT_TEST");
    assert.equal(preview.deletion,false);
    await assert.rejects(()=>cleanup.archive({campaignIds:[base.campaign.campaignId],previewDigest:preview.previewDigest,humanConfirmed:true}));
    await assert.rejects(()=>cleanup.classify({campaignIds:[base.campaign.campaignId],classification:"DEVELOPMENT_TEST"}));
    assert.equal((await cleanup.preview()).previewDigest,preview.previewDigest);
  }finally{await db.close();}
});
test("cleanup is recoverable quarantine, preserves approval/history/usage and protected data",async()=>{
  const db=await createTestDatabase();try{
    const base=await createBaseWorkflow(db);const run=await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent());
    await db.query(`UPDATE agent_runs SET metadata=metadata || '{"providerResponse":{"estimatedCostUsd":0.02,"usage":{"totalTokens":10}}}'::jsonb WHERE id=$1`,[run.runId]);
    const cleanup=new DevelopmentCleanupService(db),ids=[base.campaign.campaignId];
    const before=new DashboardDataService(db);const usage=(await before.home()).usage;
    const classified=await cleanup.classify({campaignIds:ids,classification:"DEVELOPMENT_TEST",humanConfirmed:true});
    await cleanup.archive({campaignIds:ids,previewDigest:classified.previewDigest,humanConfirmed:true});
    assert.equal((await before.campaigns()).length,0);assert.equal((await before.approvals()).length,0);assert.equal((await before.tasks()).length,0);
    assert.deepEqual((await before.home()).usage,usage);
    await assert.rejects(()=>before.decideApproval(run.approvalId,{action:"APPROVE"}));
    await assert.rejects(()=>before.saveAskCommand({campaignId:ids[0],message:"continue"}));
    const pending=await db.query<{status:string}>("SELECT status FROM approvals WHERE id=$1",[run.approvalId]);assert.equal(pending.rows[0]?.status,"PENDING");
    const counts=await db.query<{brains:number;agents:number;outputs:number}>("SELECT (SELECT count(*)::int FROM company_brains) AS brains,(SELECT count(*)::int FROM agent_registry) AS agents,(SELECT count(*)::int FROM agent_outputs) AS outputs");
    assert.deepEqual(counts.rows[0],{brains:1,agents:4,outputs:1});
    await cleanup.restore({campaignIds:ids,humanConfirmed:true});assert.equal((await before.approvals()).length,1);
    assert.equal((await before.approvals())[0]?.status,"PENDING");
    await cleanup.classify({campaignIds:ids,classification:"PRODUCTION_BUSINESS",humanConfirmed:true});
    await assert.rejects(()=>cleanup.classify({campaignIds:ids,classification:"DEVELOPMENT_TEST",humanConfirmed:true}));
  }finally{await db.close();}
});
test("stale cleanup preview and running task fail safely",async()=>{
  const db=await createTestDatabase();try{
    const base=await createBaseWorkflow(db),cleanup=new DevelopmentCleanupService(db),campaignIds=[base.campaign.campaignId];
    const old=await cleanup.classify({campaignIds,classification:"DEVELOPMENT_TEST",humanConfirmed:true});
    await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent());
    await assert.rejects(()=>cleanup.archive({campaignIds,previewDigest:old.previewDigest,humanConfirmed:true}),/preview changed/);
    await db.query("UPDATE tasks SET status='IN_PROGRESS' WHERE id=$1",[base.marketingTaskId]);
    const current=await cleanup.preview();await assert.rejects(()=>cleanup.archive({campaignIds,previewDigest:current.previewDigest,humanConfirmed:true}),/running Task/);
    assert.equal((await cleanup.preview()).rows[0]?.archivedAt,null);
  }finally{await db.close();}
});

test("settings API persists across reads and refuses cross-origin mutations, secrets never shown",async()=>{
  const db=await createTestDatabase();await new DeploymentConfigurationService(db).initializeCurrentDeployment();const server=createDashboardServer(db);
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));const address=server.address() as {port:number};const base=`http://127.0.0.1:${address.port}`;
  try{
    const config=await (await fetch(`${base}/api/config`)).json() as {revision:number};
    const content=structuredClone(PortableConfigurationDefaults);content.profile.displayName="Independent Owner";
    const response=await fetch(`${base}/api/settings`,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({content,revision:config.revision})});assert.equal(response.status,200);
    assert.equal((await (await fetch(`${base}/api/config`)).json() as {profile:{displayName:string}}).profile.displayName,"Independent Owner");
    const blocked=await fetch(`${base}/api/settings`,{method:"PUT",headers:{origin:"https://untrusted.example","content-type":"application/json"},body:JSON.stringify({content,revision:config.revision+1})});assert.equal(blocked.status,403);
    const project=JSON.parse(await readFile(new URL("../../config/project.config.json",import.meta.url),"utf8")) as {buildStatus:string};
    const status=await (await fetch(`${base}/api/system`)).json() as {releaseStatus:string};assert.equal(status.releaseStatus,project.buildStatus);
    assert.doesNotMatch(JSON.stringify(status),/sk-(?:proj-)?[A-Za-z0-9_-]{12,}|Bearer\s+|EAA[A-Za-z0-9]{20,}|"(?:password|accessToken|appSecret)"\s*:/i);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await db.close();}
});

test("bilingual Settings preserves seven sections and contains no fake Sales state",async()=>{
  for(const language of ["zh","en"]){
    const dictionary=JSON.parse(await readFile(new URL(`../../apps/dashboard/public/locales/${language}.json`,import.meta.url),"utf8"));
    const config={...PortableConfigurationDefaults,employeeAvatars:Object.fromEntries(Object.keys(PortableConfigurationDefaults.employees).map(key=>[key,"/robot.png"]))};
    const markup=settingsMarkup(config,{packages:[],dashboardVersion:"1.0.0",architectureVersion:"1.0 FROZEN",providerConfigured:true},{rows:[]},{t:(key:string)=>{assert.ok(dictionary[key],key);return dictionary[key];},employeeName:()=>"Employee",pill:()=>"Status",profileAvatarMarkup:()=>"Avatar"});
    assert.match(markup,/settings-profile/);assert.match(markup,/settings-branding/);assert.match(markup,/language.aiWorking/);assert.match(markup,/business.currency/);
    assert.doesNotMatch(markup,/API_KEY|password|access_token|Remaining Tokens/);
  }
});
test("Student defaults are generic, packaging excludes local data and Sales is installed but not configured",async()=>{
  const boundary=JSON.parse(await readFile(new URL("../../template/student-master-system/packaging-boundary.v1.json",import.meta.url),"utf8"));
  const defaults=await readFile(new URL("../../template/student-master-system/dashboard.defaults.json",import.meta.url),"utf8");
  assert.doesNotMatch(defaults,/NexRep|Student Owner|[A-Z]:\\|sk-/);assert.equal(boundary.salesStatus,"INSTALLED_NOT_CONFIGURED");assert.equal(boundary.tenantRouting,false);
  assert.ok(boundary.excludePaths.includes("storage/**"));assert.ok(boundary.excludePaths.includes(".env"));assert.ok(boundary.include.includes("database"));
});
