import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {buildBrandRenderProfile} from '../../core/editing/brand-render-profile.js';
import {EditingPackageV1Schema} from '../../schemas/editing/v1/editing-package.schema.js';

const checksum='a'.repeat(64);
function fixture(){
  const creativePackageId=randomUUID();const assetId=randomUUID();const assetVersionId=randomUUID();const rightsApprovalId=randomUUID();
  const renderProfile=buildBrandRenderProfile({companyName:'Portable Student Business',creativePackageId,companyBrainProjection:{identity:{name:'Portable Student Business'}},colors:{primary:'#123456',accent:'#ABCDEF'}});
  return {contractVersion:'1.0.0' as const,editingPackageId:randomUUID(),editingJobId:randomUUID(),campaignId:randomUUID(),creativePackage:{outputId:creativePackageId,contractVersion:'1.0.0' as const,revisionSequence:1},editingPlanApproval:{planId:randomUUID(),contractVersion:'1.0.0' as const,storyPreservationMode:'STORY_PRESERVE_FULL_CLIPS' as const,approvalId:randomUUID(),status:'APPROVED' as const,approvedBy:'human-owner',approvedAt:'2026-10-02T10:00:00+08:00'},rawAssets:[{assetId,assetVersionId,version:1,checksumSha256:checksum,mediaType:'video/mp4' as const,storageReference:{adapter:'private-filesystem',objectKey:`media/${assetId}/${assetVersionId}.mp4`},rightsApprovalId}],edl:[{order:1,rawAssetVersionId:assetVersionId,sourceInSeconds:0,sourceOutSeconds:2,timelinePositionSeconds:0,audio:{preserveSourceAudio:true,volume:1,fadeInFrames:0,fadeOutFrames:0},subtitle:{enabled:true},transition:{type:'CUT' as const,durationFrames:0}}],clipOrder:[assetVersionId],subtitleConfiguration:{enabled:true,language:'auto',whisperModel:'small' as const},render:{width:1080,height:1920,fps:30,ctaText:'Learn more',ctaDurationSeconds:1},renderProfile,rightsAndConsentEvidence:{status:'VERIFIED' as const,assetApprovalIds:[rightsApprovalId],notes:[]},productionApproval:{approvalId:randomUUID(),status:'APPROVED' as const,approvedBy:'human-owner',approvedAt:'2026-10-02T10:00:00+08:00'},workspace:{jobDirectory:`storage/editing-jobs/${randomUUID()}`}};
}

test('Editing Package binds exact asset versions, EDL order, approvals, and portable workspace paths',()=>{
  const parsed=EditingPackageV1Schema.parse(fixture());
  assert.equal(parsed.renderProfile.companyName,'Portable Student Business');
  assert.equal(parsed.renderProfile.colors.primary,'#123456');
  assert.match(parsed.renderProfile.sources.companyBrainProjectionDigest!,/^[a-f0-9]{64}$/);
  assert.throws(()=>EditingPackageV1Schema.parse({...fixture(),workspace:{jobDirectory:'C:\\developer-only\\job'}}),/Machine-specific drive paths/);
});

test('Editing Package rejects an EDL/clip-order mismatch',()=>{
  const value=fixture();
  assert.throws(()=>EditingPackageV1Schema.parse({...value,clipOrder:[randomUUID()]}),/Clip order must exactly match/);
});

test('Editing Package requires an approved story-preserving Editing Plan reference',()=>{
  const value=fixture();
  const {editingPlanApproval:_editingPlanApproval,...withoutPlanApproval}=value;
  assert.throws(()=>EditingPackageV1Schema.parse(withoutPlanApproval),/editingPlanApproval/);
  assert.throws(()=>EditingPackageV1Schema.parse({...value,editingPlanApproval:{...value.editingPlanApproval,status:'PENDING'}}),/APPROVED/);
});

test('Brand profile stays generic when no logo or business palette exists',()=>{
  const creativePackageId=randomUUID();const profile=buildBrandRenderProfile({companyName:'Student Company',creativePackageId});
  assert.deepEqual(profile.logo,{kind:'NONE',value:null});
  assert.equal(profile.logoPlacement,'NONE');
  assert.equal(profile.sources.companyBrainProjectionDigest,null);
});
