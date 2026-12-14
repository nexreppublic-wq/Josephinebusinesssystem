import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {mapWhisperCaptionsToTimeline,type WhisperBoundaryCaption} from '../../integrations/editing/remotion/remotion-editing.adapter.js';
import {SubtitleTrackV1Schema} from '../../schemas/editing/v1/subtitle-track.schema.js';

const assetVersionId=randomUUID();
const timed=(text:string,startMs:number,endMs:number,timestampMs=startMs,confidence?:number):WhisperBoundaryCaption=>confidence===undefined?{text,startMs,endMs,timestampMs}:{text,startMs,endMs,timestampMs,confidence};
const map=(captions:WhisperBoundaryCaption[])=>mapWhisperCaptionsToTimeline({captions,sourceClipIndex:2,rawAssetVersionId:assetVersionId,sourceInMs:1_000,sourceOutMs:3_000,timelineStartMs:4_000});

test('DTW token onset replaces stretched segment offsets without changing text',()=>{
  const result=map([timed(' Exact text ',0,1_330,620,.9)]);
  assert.equal(result.filtered.length,0);assert.deepEqual(result.cues[0],{cueId:'2-1',rawAssetVersionId:assetVersionId,text:' Exact text ',sourceStartMs:1620,sourceEndMs:2068,timelineStartMs:4620,timelineEndMs:5068,confidence:.9});
  assert.deepEqual(result.timingEvidence[0],{cueId:'2-1',text:' Exact text ',segmentOffsetStartMs:0,segmentOffsetEndMs:1330,dtwAnchorMs:620,alignedStartMs:620,alignedEndMs:1068,timelineStartMs:4620,timelineEndMs:5068,timingAuthority:'WHISPER_CPP_TOKEN_LEVEL_DTW_TIMESTAMP'});
});

test('editing-plan timeline start includes the deterministic transition overlap position',()=>{
  const result=mapWhisperCaptionsToTimeline({captions:[timed('from',0,490,580)],sourceClipIndex:2,rawAssetVersionId:assetVersionId,sourceInMs:0,sourceOutMs:12_033,timelineStartMs:11_767});
  assert.equal(result.cues[0]!.sourceStartMs,580);assert.equal(result.cues[0]!.timelineStartMs,12_347);assert.equal(result.timingEvidence[0]!.timelineStartMs,12_347);
});

test('DTW-aligned cue is clamped to the clip end and kept when duration remains positive',()=>{
  const result=map([timed('end',1800,2400,1950)]);assert.equal(result.cues.length,1);assert.equal(result.cues[0]!.sourceStartMs,2950);assert.equal(result.cues[0]!.sourceEndMs,3000);
});

test('a DTW onset at the exact clip end is filtered with deterministic evidence',()=>{
  const result=map([timed('after',2100,2300,2000)]);assert.equal(result.cues.length,0);assert.equal(result.filtered.length,1);assert.equal(result.filtered[0]!.reason,'ZERO_DURATION_AFTER_CLIP_BOUNDARY');
});

test('retained cue ordering is stable and invalid cues do not renumber source evidence',()=>{
  const result=map([timed('first',100,200,100),timed('invalid',400,400,2000),timed('third',300,500,300)]);assert.deepEqual(result.cues.map(cue=>cue.text),['first','third']);assert.deepEqual(result.cues.map(cue=>cue.cueId),['2-1','2-3']);
});

test('raw Whisper evidence remains byte-for-byte unchanged by mapping',()=>{
  const raw=[timed(' raw ',-10,100,10),timed('zero',200,200,400,.5)];const before=JSON.stringify(raw);map(raw);assert.equal(JSON.stringify(raw),before);
});

test('missing DTW timing fails closed instead of guessing a global offset',()=>{
  assert.throws(()=>map([{text:'unsafe',startMs:0,endMs:1200,timestampMs:null}]),/WHISPER_DTW_TIMESTAMP_REQUIRED/);
});

test('SubtitleTrackV1Schema still rejects a manually supplied zero-duration cue',()=>{
  assert.throws(()=>SubtitleTrackV1Schema.parse({contractVersion:'1.0.0',trackId:randomUUID(),editingJobId:randomUUID(),language:'en',source:'WHISPER_CPP',whisperVersion:'1.5.5',model:'small',transcriptText:'zero',cues:[{cueId:'manual-zero',rawAssetVersionId:assetVersionId,text:'zero',sourceStartMs:10,sourceEndMs:10,timelineStartMs:20,timelineEndMs:20,confidence:null}],humanReviewRequired:true}),/Subtitle source end must follow source start/);
});
