import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {AssetService} from '../../core/assets/asset-service.js';
import {LocalPrivateFilesystemAdapter} from '../../integrations/storage/local-filesystem.adapter.js';
import {createTestDatabase} from '../helpers/workflow-test-context.js';

const mp4=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(12)]);
async function* bytes(){yield mp4;}

test('Final MP4 cannot bypass the dedicated Human Production Review checklist',async()=>{
  const db=await createTestDatabase();const root=await mkdtemp(join(tmpdir(),'final-media-review-'));const assets=new AssetService(db,new LocalPrivateFilesystemAdapter(root));
  try {
    const asset=await assets.upload({campaignId:null,requestId:randomUUID(),filename:'final.mp4',source:'INTERNAL_RENDERED',sourceProvider:'test-adapter',mediaRole:'FINAL_MP4',rightsConfirmed:true,consentRequired:false,consentConfirmed:false,paidAdsAllowed:true,rightsNotes:'Derived fixture'},'video/mp4',bytes(),'editing-runtime');
    const review=await assets.submit(asset.id);
    await assert.rejects(assets.decide(review.approvalId,'APPROVE','Generic approval attempt'),/Human Production Review checklist/);
    await assert.rejects(assets.decideFinalMediaReview(review.approvalId,{action:'APPROVE',note:'Incomplete',fullPlayback:true,subtitleTiming:true,branding:true,audio:true,visualQuality:true,adsReadiness:false}),/Every Human Production Review checklist item/);
    const decision=await assets.decideFinalMediaReview(review.approvalId,{action:'APPROVE',note:'Full playback and production review passed.',fullPlayback:true,subtitleTiming:true,branding:true,audio:true,visualQuality:true,adsReadiness:true});
    assert.equal(decision.status,'APPROVED');
  } finally {await db.close();await rm(root,{recursive:true,force:true});}
});
