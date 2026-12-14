import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import test from 'node:test';
import type {AssetService} from '../../core/assets/asset-service.js';
import {buildBrandRenderProfile} from '../../core/editing/brand-render-profile.js';
import type {EditingAdapter,EditingExecution} from '../../core/editing/editing-adapter.js';
import {EditingService} from '../../core/editing/editing.service.js';
import type {ApplicationDatabase,SqlResult} from '../../database/database.js';
import {buildFinalMediaEvidence,buildNormalizationPlan,parseFfprobeDocument,validateDecodeProgress,validateFinalMedia,type FfprobeDocument,type FinalMediaExpectation} from '../../integrations/editing/remotion/final-media-qa.js';

const sha='a'.repeat(64);
const expected:FinalMediaExpectation={width:1080,height:1920,fps:30,durationSeconds:2,audioSampleRate:48000,audioChannels:2};
const probe=(overrides:{video?:Record<string,unknown>;audio?:Record<string,unknown>;format?:Record<string,unknown>}={}):FfprobeDocument=>({
  streams:[
    {codec_type:'video',codec_name:'h264',pix_fmt:'yuv420p',color_range:'tv',width:1080,height:1920,avg_frame_rate:'30/1',...overrides.video},
    {codec_type:'audio',codec_name:'aac',sample_rate:'48000',channels:2,...overrides.audio},
  ],
  format:{format_name:'mov,mp4,m4a,3gp,3g2,mj2',duration:'2.050000',...overrides.format},
});

const videoProgress='frame=60\nout_time_us=2000000\nprogress=end\n';
const audioProgress='out_time_us=2050000\nprogress=end\n';

test('accepts a complete h264/yuv420p/AAC Final MP4 contract',()=>{
  const result=validateFinalMedia({probe:probe(),expected,fileSize:1024,sha256:sha});
  assert.equal(result.video.pix_fmt,'yuv420p');
});

test('requires real full-to-limited normalization for yuvj420p provisional output',()=>{
  const plan=buildNormalizationPlan(probe({video:{pix_fmt:'yuvj420p',color_range:'pc'}}));
  assert.equal(plan.rangeConversion,'FULL_TO_LIMITED');
  assert.match(plan.videoFilter,/in_range=pc:out_range=tv/);
  assert.match(plan.videoFilter,/format=yuv420p/);
});

test('rejects yuvj420p as a Final MP4 pixel format',()=>{
  assert.throws(()=>validateFinalMedia({probe:probe({video:{pix_fmt:'yuvj420p',color_range:'pc'}}),expected,fileSize:1024,sha256:sha}),/pixel format must be yuv420p/);
});

test('rejects a wrong Final MP4 video codec',()=>{
  assert.throws(()=>validateFinalMedia({probe:probe({video:{codec_name:'hevc'}}),expected,fileSize:1024,sha256:sha}),/video codec must be h264/);
});

test('rejects a wrong Final MP4 audio codec',()=>{
  assert.throws(()=>validateFinalMedia({probe:probe({audio:{codec_name:'mp3'}}),expected,fileSize:1024,sha256:sha}),/audio codec must be aac/);
});

test('rejects Final MP4 audio that violates the 48 kHz stereo render contract',()=>{
  assert.throws(()=>validateFinalMedia({probe:probe({audio:{sample_rate:'44100',channels:1}}),expected,fileSize:1024,sha256:sha}),/audio sample rate must be 48000; audio channels must be 2/);
});

test('accepts completed video decode progress with decoded frames',()=>{
  const evidence=validateDecodeProgress('video',videoProgress);
  assert.deepEqual({exitCode:evidence.exitCode,frames:evidence.decodedFrames,progress:evidence.progress},{exitCode:0,frames:60,progress:'end'});
});

test('fails closed when video decode is incomplete or decodes no frames',()=>{
  assert.throws(()=>validateDecodeProgress('video','frame=60\nprogress=continue\n'),/did not reach the end/);
  assert.throws(()=>validateDecodeProgress('video','frame=0\nout_time_us=2000000\nprogress=end\n'),/no frames/);
});

test('accepts completed audio decode progress with processed audio duration',()=>{
  const evidence=validateDecodeProgress('audio',audioProgress);
  assert.equal(evidence.processedDurationMicros,2050000);
});

test('fails closed when audio decode is incomplete or processes no audio',()=>{
  assert.throws(()=>validateDecodeProgress('audio','out_time_us=1000\nprogress=continue\n'),/did not reach the end/);
  assert.throws(()=>validateDecodeProgress('audio','out_time_us=0\nprogress=end\n'),/no media duration/);
});

test('fails closed when ffprobe output is invalid or incomplete',()=>{
  assert.throws(()=>parseFfprobeDocument('not-json'),/ffprobe failed/);
  assert.throws(()=>parseFfprobeDocument('{"streams":[]}'),/incomplete probe/);
});

test('QA temporary sink is represented abstractly and cannot become a persisted asset path',()=>{
  const evidence=buildFinalMediaEvidence({provisionalPath:'storage/editing-jobs/job/render/provisional.mp4',finalPath:'storage/editing-jobs/job/render/final.mp4',normalization:buildNormalizationPlan(probe()),probe:probe(),expected,fileSize:1024,sha256:sha,videoDecode:validateDecodeProgress('video',videoProgress),audioDecode:validateDecodeProgress('audio',audioProgress)});
  const serialized=JSON.stringify(evidence);
  assert.match(serialized,/OS_DISCARD/);
  assert.doesNotMatch(serialized,/NUL|\/dev\/null/);
  assert.equal(evidence.probe.normalization.output,'storage/editing-jobs/job/render/final.mp4');
});

test('persisted QA evidence contains no machine-specific path',()=>{
  const evidence=buildFinalMediaEvidence({provisionalPath:'storage/editing-jobs/job/render/provisional.mp4',finalPath:'storage/editing-jobs/job/render/final.mp4',normalization:buildNormalizationPlan(probe()),probe:probe(),expected,fileSize:1024,sha256:sha,videoDecode:validateDecodeProgress('video',videoProgress),audioDecode:validateDecodeProgress('audio',audioProgress)});
  assert.doesNotMatch(JSON.stringify(evidence),/[A-Za-z]:[\\/]|Users[\\/]/);
  assert.throws(()=>buildFinalMediaEvidence({...({provisionalPath:'C:\\Users\\developer\\provisional.mp4',finalPath:'storage/final.mp4',normalization:buildNormalizationPlan(probe()),probe:probe(),expected,fileSize:1024,sha256:sha,videoDecode:validateDecodeProgress('video',videoProgress),audioDecode:validateDecodeProgress('audio',audioProgress)})}),/workspace-relative/);
});

function packageFixture(){
  const creativePackageId=randomUUID();const assetId=randomUUID();const assetVersionId=randomUUID();const rightsApprovalId=randomUUID();const approvalId=randomUUID();
  return {contractVersion:'1.0.0' as const,editingPackageId:randomUUID(),editingJobId:randomUUID(),campaignId:randomUUID(),creativePackage:{outputId:creativePackageId,contractVersion:'1.0.0' as const,revisionSequence:1},editingPlanApproval:{planId:randomUUID(),contractVersion:'1.0.0' as const,storyPreservationMode:'STORY_PRESERVE_FULL_CLIPS' as const,approvalId:randomUUID(),status:'APPROVED' as const,approvedBy:'human-owner',approvedAt:'2026-10-02T10:00:00+08:00'},rawAssets:[{assetId,assetVersionId,version:1,checksumSha256:sha,mediaType:'video/mp4' as const,storageReference:{adapter:'private-filesystem',objectKey:`media/${assetId}/${assetVersionId}.mp4`},rightsApprovalId}],edl:[{order:1,rawAssetVersionId:assetVersionId,sourceInSeconds:0,sourceOutSeconds:2,timelinePositionSeconds:0,audio:{preserveSourceAudio:true,volume:1,fadeInFrames:0,fadeOutFrames:0},subtitle:{enabled:false},transition:{type:'CUT' as const,durationFrames:0}}],clipOrder:[assetVersionId],subtitleConfiguration:{enabled:false,language:'auto',whisperModel:'small' as const},render:{width:1080,height:1920,fps:30,ctaText:null,ctaDurationSeconds:0},renderProfile:buildBrandRenderProfile({companyName:'Portable Student Business',creativePackageId}),rightsAndConsentEvidence:{status:'VERIFIED' as const,assetApprovalIds:[rightsApprovalId],notes:[]},productionApproval:{approvalId,status:'APPROVED' as const,approvedBy:'human-owner',approvedAt:'2026-10-02T10:00:00+08:00'},workspace:{jobDirectory:`storage/editing-jobs/${randomUUID()}`}};
}

function serviceHarness(mode:'PASS'|'FAIL'){
  const pkg=packageFixture();const queries:string[]=[];let persisted=0;let reviewCreated=0;
  const db:ApplicationDatabase={
    async query<Row>(sql:string):Promise<SqlResult<Row>>{queries.push(sql);if(sql.includes('SELECT o.payload'))return {rows:[{payload:{revision:{sequence:1}},approval_id:pkg.productionApproval.approvalId,status:'APPROVED',decided_at:'2026-10-02T02:00:00Z'} as Row],rowCount:1};return {rows:[],rowCount:0};},
    async exec(){},async transaction<Result>(work:any):Promise<Result>{return work(this);},async close(){},
  };
  const finalAsset={assetId:randomUUID(),assetVersionId:randomUUID(),version:1,storageReference:{adapter:'private-filesystem',objectKey:'media/final/final.mp4'},checksumSha256:sha,byteSize:1024,humanProductionReview:{approvalId:randomUUID(),status:'PENDING' as const}};
  const assets={
    storage:{exists:async()=>true,retrieve:async function*(){yield Buffer.from('raw');}},
    detail:async()=>({assetId:pkg.rawAssets[0]!.assetId,version:1,checksum:sha,mediaType:'video/mp4',mediaRole:'RAW_VIDEO',status:'APPROVED',approvalStatus:'APPROVED',approvalId:pkg.rawAssets[0]!.rightsApprovalId,rights_confirmed:true,consent_required:false,consent_confirmed:false,objectKey:'media/raw/raw.mp4',filename:'raw.mp4'}),
    persistFinalMedia:async(input:any)=>{for await(const _chunk of input.body){}persisted++;reviewCreated++;return finalAsset;},
  } as unknown as AssetService;
  const execution:EditingExecution={finalPath:resolve(process.cwd(),'package.json'),checksumSha256:sha,byteSize:1024,media:{durationSeconds:2,width:1080,height:1920,fps:30,codec:'h264',pixelFormat:'yuv420p',audioCodec:'aac',audioChannels:2,audioSampleRate:48000},subtitleTrack:null,evidence:{render:{status:'PASS',rawRender:'storage/editing-jobs/job/render/provisional.mp4'},probe:{status:'PASS',videoCodec:'h264',pixelFormat:'yuv420p',audioCodec:'aac'},fullVideoDecode:'PASS',fullAudioDecode:'PASS',qaStatus:'TECHNICAL_PASS_HUMAN_REVIEW_REQUIRED'}};
  const adapter:EditingAdapter={execute:async()=>{if(mode==='FAIL')throw new Error('Final MP4 media QA failed: pixel format must be yuv420p.');return execution;}};
  return {service:new EditingService(db,assets,adapter),pkg,queries,counters:()=>({persisted,reviewCreated}),finalAsset};
}

test('QA failure prevents EditingResult success',async()=>{
  const harness=serviceHarness('FAIL');
  await assert.rejects(harness.service.execute(harness.pkg),/media QA failed/);
  assert.equal(harness.queries.some((sql)=>sql.includes("status='TECHNICAL_PASS'")),false);
  assert.equal(harness.queries.some((sql)=>sql.includes("status='FAILED'")),true);
});

test('QA failure prevents FINAL_MP4 persistence',async()=>{
  const harness=serviceHarness('FAIL');
  await assert.rejects(harness.service.execute(harness.pkg),/media QA failed/);
  assert.equal(harness.counters().persisted,0);
});

test('QA failure prevents Human Production Review creation',async()=>{
  const harness=serviceHarness('FAIL');
  await assert.rejects(harness.service.execute(harness.pkg),/media QA failed/);
  assert.equal(harness.counters().reviewCreated,0);
});

test('complete QA permits FINAL_MP4 persistence and creates only a pending Human Production Review',async()=>{
  const harness=serviceHarness('PASS');
  const result=await harness.service.execute(harness.pkg);
  assert.deepEqual(harness.counters(),{persisted:1,reviewCreated:1});
  assert.equal(result.humanProductionReview.status,'PENDING');
  assert.equal(harness.queries.some((sql)=>sql.includes("status='TECHNICAL_PASS'")),true);
});
