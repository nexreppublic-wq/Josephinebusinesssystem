import {createReadStream} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {mkdir,realpath,stat,writeFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {basename,isAbsolute,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PGliteDatabase} from '../database/dev/pglite-database.js';
import {applyDevelopmentMigrations,applyPortableSeed} from '../database/dev/migration-runner.js';
import {SqlCompanyBrainService} from '../core/company-brain/services/sql-company-brain.service.js';
import {CompanyBrainV1Schema} from '../schemas/company-brain/v1/company-brain.schema.js';
import {WorkflowEngineV1} from '../core/workflow-engine/workflow-engine.js';
import {FakeMarketingAgent} from '../core/agent-runtime/adapters/fake-marketing-agent.js';
import {FakeBrandAgent} from '../core/agent-runtime/adapters/fake-brand-agent.js';
import {LocalPrivateFilesystemAdapter} from '../integrations/storage/local-filesystem.adapter.js';
import {AssetService} from '../core/assets/asset-service.js';
import {buildBrandRenderProfile} from '../core/editing/brand-render-profile.js';
import {EditingService} from '../core/editing/editing.service.js';
import {buildEditingPackageFromApprovedPlan,createStoryPreservingEditingPlan,decideEditingPlan,plannedDurationSeconds} from '../core/editing/story-preserving-editing-planner.js';
import {RemotionEditingAdapter} from '../integrations/editing/remotion/remotion-editing.adapter.js';
import {IdentifierSchema} from '../schemas/common/v1/common.schema.js';

const required=(name:string)=>{const value=process.env[name]?.trim();if(!value)throw new Error(`${name} is required.`);return value;};
const workspace=resolve(fileURLToPath(new URL('..',import.meta.url)));
const insideWorkspace=async(name:string,value:string)=>{if(isAbsolute(value))throw new Error(`${name} must be a workspace-relative path.`);const target=resolve(workspace,value);if(target!==workspace&&!target.startsWith(workspace+sep))throw new Error(`${name} must stay inside the Student workspace.`);const canonical=await realpath(target);if(canonical!==workspace&&!canonical.startsWith(workspace+sep))throw new Error(`${name} cannot resolve through a link outside the Student workspace.`);return canonical;};
const dependencyRuntimeRoot=await insideWorkspace('BRAND_EDITING_DEPENDENCY_RUNTIME_ROOT',required('BRAND_EDITING_DEPENDENCY_RUNTIME_ROOT'));
const whisperCppDirectory=await insideWorkspace('WHISPER_CPP_DIR',required('WHISPER_CPP_DIR'));
const whisperModelPath=await insideWorkspace('WHISPER_MODEL_PATH',required('WHISPER_MODEL_PATH'));
const clips=[];for(const value of required('BRAND_EDITING_RAW_CLIPS').split(';').map(value=>value.trim()).filter(Boolean))clips.push(await insideWorkspace('BRAND_EDITING_RAW_CLIPS',value));
if(clips.length<1)throw new Error('BRAND_EDITING_RAW_CLIPS must contain at least one semicolon-delimited MP4 path.');
const browserCandidates=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter((value):value is string=>Boolean(value)).map((root)=>join(root,'Google','Chrome','Application','chrome.exe'));
let browserExecutable:string|undefined;for(const candidate of browserCandidates){try{if((await stat(candidate)).isFile()){browserExecutable=candidate;break;}}catch{}}
if(!browserExecutable)throw new Error('CONFIGURATION_REQUIRED: no supported Chromium/Chrome runtime was discovered.');
const cli=resolve(dependencyRuntimeRoot,'node_modules','@remotion','cli','remotion-cli.js');const dependencyPackages=['remotion','react','react-dom','@remotion/cli','@remotion/install-whisper-cpp','@remotion/renderer'];
for(const packageName of dependencyPackages)await insideWorkspace(`dependency ${packageName}`,resolve(dependencyRuntimeRoot,'node_modules',packageName,'package.json').slice(workspace.length+1));
if(!(await stat(resolve(whisperCppDirectory,process.platform==='win32'?'main.exe':'main')).catch(()=>null))?.isFile())throw new Error('INSTALL_REQUIRED: whisper.cpp executable is missing.');
if(!(await stat(whisperModelPath)).isFile())throw new Error('INSTALL_REQUIRED: Whisper model is missing.');
const execute=promisify(execFile);await execute(process.execPath,[cli,'ffmpeg','-version'],{cwd:workspace,windowsHide:true});await execute(process.execPath,[cli,'ffprobe','-version'],{cwd:workspace,windowsHide:true});
if(clips.length!==3)throw new Error('REAL_3X12_ASSET_SET_REQUIRED: exactly three approved source clips are required.');
const probedClips:Array<{path:string;seconds:number;evidenceSource:'FFPROBE'}>=[];
for(const [index,path] of clips.entries()){
  const {stdout}=await execute(process.execPath,[cli,'ffprobe','-v','error','-show_entries','format=duration','-of','json',path],{cwd:workspace,windowsHide:true,maxBuffer:1024*1024});
  const seconds=Number(JSON.parse(stdout)?.format?.duration);
  if(!Number.isFinite(seconds)||seconds<=0)throw new Error(`PROVEN_SOURCE_DURATION_REQUIRED: source clip ${index+1}.`);
  if(seconds<10||seconds>14)throw new Error(`REAL_3X12_ASSET_SET_REQUIRED: source clip ${index+1} is ${seconds}s.`);
  probedClips.push({path,seconds,evidenceSource:'FFPROBE' as const});
}
process.stdout.write(`${JSON.stringify({event:'DEPENDENCY_PREFLIGHT',status:'PASS',remotionRuntime:'WORKSPACE_LOCAL',browserRuntime:'DISCOVERED_SYSTEM_INSTALLATION',ffmpeg:'PASS',ffprobe:'PASS',whisperCpp:'PASS',whisperModel:{status:'PASS',bytes:(await stat(whisperModelPath)).size},rawClips:{status:'PASS',count:clips.length,durationsSeconds:probedClips.map(clip=>clip.seconds)}},null,2)}\n`);
const runId=randomUUID();const runRoot=resolve(workspace,'storage','editing-e2e',runId);await mkdir(runRoot,{recursive:true});
const db=await PGliteDatabase.persistent(resolve(runRoot,'db'));
try {
  await applyDevelopmentMigrations(db);await applyPortableSeed(db);await db.query("UPDATE agent_registry SET status='LIVE',installed_at=CURRENT_TIMESTAMP WHERE agent_id IN ('marketing-manager','brand-ambassador')");
  const now=new Date().toISOString();const companyBrainId=randomUUID();
  const companyBrain=CompanyBrainV1Schema.parse({schemaVersion:'1.0.0',id:companyBrainId,displayName:'Student Business',defaultLocale:'en-SG',defaultTimezone:'Asia/Singapore',entries:[],metadata:{},createdAt:now,updatedAt:now});
  await db.transaction(async tx=>new SqlCompanyBrainService(tx).create(companyBrain));
  const engine=new WorkflowEngineV1(db);const campaign=await engine.createCampaign({companyBrainId,name:'Brand Editing Integration Certification',objective:'Verify a real local editing vertical slice.'});const marketingTaskId=await engine.createMarketingTask(campaign.campaignId);
  const humanReviewer=IdentifierSchema.parse('human-reviewer');
  const marketing=await engine.runAgentTask(marketingTaskId,new FakeMarketingAgent());const marketingDecision=await engine.decideApproval(marketing.approvalId,'APPROVED',humanReviewer,'Human-approved local integration fixture.');
  const brand=await engine.runAgentTask(marketingDecision.nextTaskId!,new FakeBrandAgent());await engine.decideApproval(brand.approvalId,'APPROVED',humanReviewer,'Human-approved Creative Package for local editing verification.');
  const storage=new LocalPrivateFilesystemAdapter(resolve(runRoot,'private-assets'));const assets=new AssetService(db,storage);const rawAssets=[];
  for(const [index,path] of clips.entries()){
    if(!basename(path).toLowerCase().endsWith('.mp4')||(await stat(path)).size===0)throw new Error(`Raw clip must be a non-empty MP4: ${path}`);
    const asset=await assets.upload({campaignId:campaign.campaignId,requestId:randomUUID(),filename:`raw-clip-${index+1}.mp4`,source:'USER_UPLOADED',sourceProvider:'approved-local-e2e-media',mediaRole:'RAW_VIDEO',creativeOutputId:brand.outputId,rightsConfirmed:true,consentRequired:false,consentConfirmed:false,paidAdsAllowed:true,rightsNotes:'Approved local media supplied for the editing integration E2E.'},'video/mp4',createReadStream(path),'human-reviewer');
    const review=await assets.submit(asset.id);await assets.decide(review.approvalId,'APPROVE','Local E2E raw-media rights and usage reviewed.');rawAssets.push(await assets.detail(asset.id));
  }
  const approval=(await db.query<any>('SELECT id,status,decided_at::text AS decided_at FROM approvals WHERE id=$1',[brand.approvalId])).rows[0];
  const creativePayload=(await db.query<any>('SELECT payload FROM agent_outputs WHERE id=$1',[brand.outputId])).rows[0]?.payload;
  const ctaText=creativePayload?.creativePlan?.copyVariants?.[0]?.cta;
  if(typeof ctaText!=='string'||!ctaText.trim())throw new Error('Approved Creative Package CTA is required.');
  const planId=randomUUID();const planApprovalId=randomUUID();
  const pendingPlan=createStoryPreservingEditingPlan({
    planId,approvalId:planApprovalId,campaignId:campaign.campaignId,
    creativePackage:{outputId:brand.outputId,contractVersion:'1.0.0',revisionSequence:1},
    sourceAssets:rawAssets.map((asset,index)=>({assetId:asset.assetId,assetVersionId:asset.id,version:asset.version,checksumSha256:asset.checksum,mediaType:'video/mp4',storageReference:{adapter:asset.storageAdapter,objectKey:asset.objectKey},rightsApprovalId:asset.approvalId,sourceOrder:index+1,duration:{seconds:probedClips[index]!.seconds,evidence:{source:probedClips[index]!.evidenceSource,reference:`asset-version:${asset.id}`}}})),
    transitionPolicy:{type:'FADE',durationFrames:8},
    subtitleConfiguration:{enabled:true,language:'auto',whisperModel:'small'},
    render:{width:1080,height:1920,fps:30,ctaText:ctaText.trim(),ctaDurationSeconds:1},
    renderProfile:buildBrandRenderProfile({companyName:companyBrain.displayName,creativePackageId:brand.outputId,companyBrainProjection:companyBrain}),
    rightsAndConsentEvidence:{status:'VERIFIED',assetApprovalIds:rawAssets.map(asset=>asset.approvalId),notes:['Every Raw Video asset passed a local Human rights review.']},
  });
  const calculatedTimelineDurationSeconds=plannedDurationSeconds(pendingPlan);
  const expectedFromSources=probedClips.reduce((total,clip)=>total+clip.seconds,0)-(pendingPlan.sourceAssets.length-1)*pendingPlan.transitionPolicy.durationFrames/pendingPlan.render.fps;
  if(calculatedTimelineDurationSeconds<35||calculatedTimelineDurationSeconds>36||Math.abs(calculatedTimelineDurationSeconds-expectedFromSources)>0.001)throw new Error(`UNEXPECTED_EDITING_PLAN_DURATION: ${calculatedTimelineDurationSeconds}.`);
  process.stdout.write(`${JSON.stringify({event:'EDITING_PLAN_READY',status:'PENDING_HUMAN_APPROVAL',planId,sourceDurationsSeconds:probedClips.map(clip=>clip.seconds),calculatedTimelineDurationSeconds},null,2)}\n`);
  const approvedPlan=decideEditingPlan(pendingPlan,{action:'APPROVE',decidedBy:humanReviewer,decidedAt:new Date().toISOString(),note:'Bounded local Golden Path certification authorized by Human Review.'});
  const editingJobId=randomUUID();const editingPackageId=randomUUID();
  const pkg=buildEditingPackageFromApprovedPlan(approvedPlan,{editingPackageId,editingJobId,productionApproval:{approvalId:approval.id,status:'APPROVED',approvedBy:humanReviewer,approvedAt:new Date(approval.decided_at).toISOString()},workspace:{jobDirectory:`storage/editing-jobs/${editingJobId}`}});
  const adapter=new RemotionEditingAdapter({workspaceRoot:workspace,dependencyRuntimeRoot,whisperCppDirectory,whisperModelPath,browserExecutable});
  const result=await new EditingService(db,assets,adapter).execute(pkg);const report={runId,runRoot,editingPlan:{planId,sourceDurationsSeconds:probedClips.map(clip=>clip.seconds),calculatedTimelineDurationSeconds,humanApproval:approvedPlan.humanApproval},editingPackageId,result,rawAssetVersions:rawAssets.map(asset=>({assetId:asset.assetId,assetVersionId:asset.id,checksumSha256:asset.checksum,approvalId:asset.approvalId})),externalCalls:0,humanProductionReview:result.humanProductionReview};await writeFile(resolve(runRoot,'e2e-result.json'),`${JSON.stringify(report,null,2)}\n`,'utf8');process.stdout.write(`${JSON.stringify(report,null,2)}\n`);
} finally {await db.close();}
