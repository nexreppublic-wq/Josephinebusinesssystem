import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {copyFile,lstat,mkdir,readFile,stat,symlink,writeFile} from 'node:fs/promises';
import {basename,dirname,extname,resolve,sep} from 'node:path';
import type {EditingAdapter,EditingAssetSource,EditingExecution} from '../../../core/editing/editing-adapter.js';
import type {EditingPackageV1} from '../../../schemas/editing/v1/editing-package.schema.js';
import {SubtitleTrackV1Schema} from '../../../schemas/editing/v1/subtitle-track.schema.js';
import {groupWhisperWordsIntoPhrases} from '../../../core/editing/subtitle-presentation.js';
import {buildFinalMediaEvidence,buildNormalizationPlan,parseFfprobeDocument,selectMediaStreams,validateDecodeProgress,validateFinalMedia,type FinalMediaExpectation} from './final-media-qa.js';

export interface RemotionEditingConfiguration {
  workspaceRoot:string;
  dependencyRuntimeRoot:string;
  whisperCppDirectory:string;
  whisperModelPath:string;
  whisperCppVersion?:string;
  browserExecutable?:string;
}

type CommandResult={stdout:string;stderr:string};
const FINAL_AUDIO_SAMPLE_RATE=48000;
const FINAL_AUDIO_CHANNELS=2;
export interface WhisperBoundaryCaption {text:string;startMs:number;endMs:number;timestampMs?:number|null;confidence?:number|null}
export interface FilteredSubtitleBoundaryEvidence {sourceClipIndex:number;rawAssetVersionId:string;originalStartMs:number;originalEndMs:number;mappedStartMs:number;mappedEndMs:number;reason:'ZERO_DURATION_AFTER_CLIP_BOUNDARY'}
export interface DtwSubtitleTimingEvidence {cueId:string;text:string;segmentOffsetStartMs:number;segmentOffsetEndMs:number;dtwAnchorMs:number;alignedStartMs:number;alignedEndMs:number;timelineStartMs:number;timelineEndMs:number;timingAuthority:'WHISPER_CPP_TOKEN_LEVEL_DTW_TIMESTAMP'}
const clamp=(value:number,minimum:number,maximum:number)=>Math.min(maximum,Math.max(minimum,value));
export function alignWhisperCaptionsWithDtw(captions:WhisperBoundaryCaption[],durationMs:number){
  if(!Number.isFinite(durationMs)||durationMs<=0)throw new Error('Positive source clip duration is required for subtitle timing alignment.');
  const spoken=captions.filter(caption=>caption.text.trim());
  for(const caption of spoken)if(typeof caption.timestampMs!=='number'||!Number.isFinite(caption.timestampMs)||caption.timestampMs<0)throw new Error('WHISPER_DTW_TIMESTAMP_REQUIRED: local token timing cannot be aligned safely.');
  return captions.map((caption,index)=>{
    if(!caption.text.trim())return {...caption,startMs:caption.startMs,endMs:caption.endMs};
    const startMs=clamp(caption.timestampMs!,0,durationMs);const next=captions.slice(index+1).find(candidate=>candidate.text.trim());
    const nextStartMs=next&&typeof next.timestampMs==='number'&&Number.isFinite(next.timestampMs)&&next.timestampMs>=0?clamp(next.timestampMs,0,durationMs):durationMs;
    const visibleCharacters=caption.text.trim().replace(/\s/g,'').length;
    const estimatedMinimumDurationMs=clamp(160+visibleCharacters*32,220,720);
    const punctuationTailMs=/[,.!?]$/.test(caption.text.trim())?160:120;
    const unconstrainedEndMs=Math.max(startMs+estimatedMinimumDurationMs,startMs+punctuationTailMs);
    const endMs=clamp(Math.max(startMs+80,Math.min(unconstrainedEndMs,nextStartMs-20)),startMs,durationMs);
    return {...caption,startMs,endMs};
  });
}
export function mapWhisperCaptionsToTimeline(input:{captions:WhisperBoundaryCaption[];sourceClipIndex:number;rawAssetVersionId:string;sourceInMs:number;sourceOutMs:number;timelineStartMs:number}){
  const durationMs=input.sourceOutMs-input.sourceInMs;const cues:Array<{cueId:string;rawAssetVersionId:string;text:string;sourceStartMs:number;sourceEndMs:number;timelineStartMs:number;timelineEndMs:number;confidence:number|null}>=[];const filtered:FilteredSubtitleBoundaryEvidence[]=[];const timingEvidence:DtwSubtitleTimingEvidence[]=[];
  const aligned=alignWhisperCaptionsWithDtw(input.captions,durationMs);
  aligned.forEach((caption,index)=>{const relativeStart=Math.max(caption.startMs,0);const relativeEnd=Math.min(caption.endMs,durationMs);if(relativeEnd<=relativeStart){filtered.push({sourceClipIndex:input.sourceClipIndex,rawAssetVersionId:input.rawAssetVersionId,originalStartMs:caption.startMs,originalEndMs:caption.endMs,mappedStartMs:relativeStart,mappedEndMs:relativeEnd,reason:'ZERO_DURATION_AFTER_CLIP_BOUNDARY'});return;}if(!caption.text.trim())return;const cueId=`${input.sourceClipIndex}-${index+1}`;const timelineStartMs=input.timelineStartMs+relativeStart;const timelineEndMs=input.timelineStartMs+relativeEnd;cues.push({cueId,rawAssetVersionId:input.rawAssetVersionId,text:caption.text,sourceStartMs:input.sourceInMs+relativeStart,sourceEndMs:input.sourceInMs+relativeEnd,timelineStartMs,timelineEndMs,confidence:caption.confidence??null});timingEvidence.push({cueId,text:caption.text,segmentOffsetStartMs:input.captions[index]!.startMs,segmentOffsetEndMs:input.captions[index]!.endMs,dtwAnchorMs:input.captions[index]!.timestampMs!,alignedStartMs:relativeStart,alignedEndMs:relativeEnd,timelineStartMs,timelineEndMs,timingAuthority:'WHISPER_CPP_TOKEN_LEVEL_DTW_TIMESTAMP'});});
  return {cues,filtered,timingEvidence};
}
const run=(executable:string,args:string[],options:{cwd:string;env?:NodeJS.ProcessEnv}):Promise<CommandResult>=>new Promise((ok,fail)=>{
  const child=spawn(executable,args,{cwd:options.cwd,env:{...process.env,...options.env},windowsHide:true});let stdout='';let stderr='';
  child.stdout.on('data',(value)=>stdout+=String(value));child.stderr.on('data',(value)=>stderr+=String(value));child.on('error',fail);child.on('close',(code)=>code===0?ok({stdout,stderr}):fail(new Error(`${basename(executable)} exited ${code}: ${stderr.slice(-4000)}`)));
});
const hashFile=async(path:string)=>new Promise<string>((ok,fail)=>{const hash=createHash('sha256');const stream=createReadStream(path);stream.on('data',(chunk)=>hash.update(chunk));stream.on('error',fail);stream.on('end',()=>ok(hash.digest('hex')));});
const portable=(root:string,path:string)=>path.slice(resolve(root).length+1).replaceAll('\\','/');

export class RemotionEditingAdapter implements EditingAdapter {
  constructor(private readonly config:RemotionEditingConfiguration){}

  async execute(pkg:EditingPackageV1,assets:EditingAssetSource[]):Promise<EditingExecution>{
    const jobRoot=this.insideWorkspace(pkg.workspace.jobDirectory);const publicRoot=resolve(jobRoot,'public');const mediaRoot=resolve(publicRoot,'media');const evidenceRoot=resolve(jobRoot,'evidence');
    await Promise.all([mkdir(mediaRoot,{recursive:true}),mkdir(evidenceRoot,{recursive:true})]);
    await this.linkDependencies(jobRoot);
    const cli=resolve(this.config.dependencyRuntimeRoot,'node_modules/@remotion/cli/remotion-cli.js');
    const runtimeEntry=resolve(jobRoot,'entry.jsx');const worker=resolve(jobRoot,'transcribe-worker.mjs');
    await copyFile(new URL('./runtime/entry.jsx',import.meta.url),runtimeEntry);await copyFile(new URL('./runtime/transcribe-worker.mjs',import.meta.url),worker);
    const staged=new Map<string,string>();
    for(const source of assets){const path=resolve(mediaRoot,`${source.assetVersionId}${extname(source.filename)||'.mp4'}`);await this.writeStream(path,source.stream());if(await hashFile(path)!==source.checksumSha256)throw new Error(`Staged Raw Asset checksum mismatch: ${source.assetVersionId}`);staged.set(source.assetVersionId,path);}
    const subtitles=pkg.subtitleConfiguration.enabled?await this.transcribe(pkg,staged,jobRoot,cli,worker):null;
    const props=this.renderProps(pkg,staged,publicRoot,subtitles?.cues??[]);const propsPath=resolve(jobRoot,'render-props.json');await writeFile(propsPath,JSON.stringify(props),'utf8');
    const provisionalRender=resolve(jobRoot,'render','provisional.mp4');const finalRender=resolve(jobRoot,'render','final.mp4');await mkdir(dirname(provisionalRender),{recursive:true});
    const renderArgs=[cli,'render',runtimeEntry,'StudentBrandFinal',provisionalRender,`--props=${propsPath}`,`--public-dir=${publicRoot}`,'--codec=h264','--audio-codec=aac','--pixel-format=yuv420p','--concurrency=2','--log=info'];
    if(this.config.browserExecutable)renderArgs.push(`--browser-executable=${this.config.browserExecutable}`);
    await run(process.execPath,renderArgs,{cwd:jobRoot});
    const provisionalProbe=parseFfprobeDocument((await run(process.execPath,[cli,'ffprobe','-v','error','-show_streams','-show_format','-of','json',provisionalRender],{cwd:jobRoot})).stdout);
    const provisionalStreams=selectMediaStreams(provisionalProbe);const normalization=buildNormalizationPlan(provisionalProbe);const provisionalAudioSampleRate=Number(provisionalStreams.audio.sample_rate);const provisionalAudioChannels=Number(provisionalStreams.audio.channels);
    if(!Number.isInteger(provisionalAudioSampleRate)||provisionalAudioSampleRate<=0||!Number.isInteger(provisionalAudioChannels)||provisionalAudioChannels<=0)throw new Error('Provisional MP4 audio contract is incomplete.');
    const normalizationArgs=[cli,'ffmpeg','-v','error','-y','-i',provisionalRender,'-map','0:v:0','-map','0:a:0','-vf',normalization.videoFilter,'-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ar',String(FINAL_AUDIO_SAMPLE_RATE),'-ac',String(FINAL_AUDIO_CHANNELS),'-movflags','+faststart'];
    if(normalization.outputColorRange)normalizationArgs.push('-color_range',normalization.outputColorRange);
    normalizationArgs.push(finalRender);
    await run(process.execPath,normalizationArgs,{cwd:jobRoot});
    const probe=parseFfprobeDocument((await run(process.execPath,[cli,'ffprobe','-v','error','-show_streams','-show_format','-of','json',finalRender],{cwd:jobRoot})).stdout);
    const discardSink=process.platform==='win32'?'NUL':'/dev/null';
    const videoDecode=validateDecodeProgress('video',(await run(process.execPath,[cli,'ffmpeg','-v','error','-y','-i',finalRender,'-map','0:v:0','-an','-c:v','rawvideo','-pix_fmt','yuv420p','-f','avi','-progress','pipe:1','-nostats',discardSink],{cwd:jobRoot})).stdout);
    const audioDecode=validateDecodeProgress('audio',(await run(process.execPath,[cli,'ffmpeg','-v','error','-y','-i',finalRender,'-map','0:a:0','-vn','-c:a','pcm_s16le','-f','wav','-progress','pipe:1','-nostats',discardSink],{cwd:jobRoot})).stdout);
    const file=await stat(finalRender);const checksumSha256=await hashFile(finalRender);const expectedDurationSeconds=Math.max(...pkg.edl.map((decision)=>decision.timelinePositionSeconds+decision.sourceOutSeconds-decision.sourceInSeconds));
    const expected:FinalMediaExpectation={width:pkg.render.width,height:pkg.render.height,fps:pkg.render.fps,durationSeconds:expectedDurationSeconds,audioSampleRate:FINAL_AUDIO_SAMPLE_RATE,audioChannels:FINAL_AUDIO_CHANNELS};
    const qualified=validateFinalMedia({probe,expected,fileSize:file.size,sha256:checksumSha256});
    const evidence=buildFinalMediaEvidence({provisionalPath:portable(this.config.workspaceRoot,provisionalRender),finalPath:portable(this.config.workspaceRoot,finalRender),normalization,probe,expected,fileSize:file.size,sha256:checksumSha256,videoDecode,audioDecode});
    return {finalPath:finalRender,checksumSha256,byteSize:file.size,media:{durationSeconds:qualified.durationSeconds,width:qualified.video.width!,height:qualified.video.height!,fps:qualified.fps,codec:'h264',pixelFormat:'yuv420p',audioCodec:'aac',audioChannels:qualified.audio.channels!,audioSampleRate:qualified.audioSampleRate},subtitleTrack:subtitles,evidence};
  }

  private insideWorkspace(relativePath:string){const root=resolve(this.config.workspaceRoot);const target=resolve(root,relativePath);if(target!==root&&!target.startsWith(root+sep))throw new Error('Editing job path must stay inside the workspace.');return target;}
  private async linkDependencies(jobRoot:string){const target=resolve(this.config.dependencyRuntimeRoot,'node_modules');const link=resolve(jobRoot,'node_modules');if(!(await lstat(target)).isDirectory())throw new Error('Remotion dependency runtime is unavailable.');try{await lstat(link);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;await symlink(target,link,process.platform==='win32'?'junction':'dir');}}
  private async writeStream(path:string,body:AsyncIterable<Uint8Array>){const {open}=await import('node:fs/promises');const handle=await open(path,'wx');try{for await(const chunk of body)await handle.write(Buffer.from(chunk));}finally{await handle.close();}}
  private async transcribe(pkg:EditingPackageV1,staged:Map<string,string>,jobRoot:string,cli:string,worker:string){
    const modelName=`ggml-${pkg.subtitleConfiguration.whisperModel}.bin`;if(basename(this.config.whisperModelPath)!==modelName)throw new Error(`Whisper model path must end with ${modelName}.`);if(!(await lstat(this.config.whisperCppDirectory)).isDirectory()||!(await lstat(this.config.whisperModelPath)).isFile())throw new Error('Configured local whisper.cpp runtime or model is unavailable.');
    const cues:any[]=[];const filteredCues:FilteredSubtitleBoundaryEvidence[]=[];const timingEvidence:DtwSubtitleTimingEvidence[]=[];const transcripts:string[]=[];let language=pkg.subtitleConfiguration.language;
    for(const decision of pkg.edl){if(!decision.subtitle.enabled)continue;const assetPath=staged.get(decision.rawAssetVersionId)!;const wav=resolve(jobRoot,'evidence',`${decision.order}-${decision.rawAssetVersionId}.wav`);await run(process.execPath,[cli,'ffmpeg','-y','-ss',String(decision.sourceInSeconds),'-t',String(decision.sourceOutSeconds-decision.sourceInSeconds),'-i',assetPath,'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le',wav],{cwd:jobRoot});
      const configPath=resolve(jobRoot,'evidence',`${decision.order}-whisper-input.json`);const outputPath=resolve(jobRoot,'evidence',`${decision.order}-whisper-output.json`);await writeFile(configPath,JSON.stringify({inputPath:wav,whisperPath:this.config.whisperCppDirectory,whisperCppVersion:this.config.whisperCppVersion??'1.5.5',model:pkg.subtitleConfiguration.whisperModel,modelFolder:dirname(this.config.whisperModelPath),language:pkg.subtitleConfiguration.language}),'utf8');await run(process.execPath,[worker,configPath,outputPath],{cwd:jobRoot});const result=JSON.parse(await readFile(outputPath,'utf8'));language=result.language||language;transcripts.push(result.transcript);
      const inMs=Math.round(decision.sourceInSeconds*1000);const outMs=Math.round(decision.sourceOutSeconds*1000);const timelineMs=Math.round(decision.timelinePositionSeconds*1000);const mapped=mapWhisperCaptionsToTimeline({captions:result.captions,sourceClipIndex:decision.order,rawAssetVersionId:decision.rawAssetVersionId,sourceInMs:inMs,sourceOutMs:outMs,timelineStartMs:timelineMs});cues.push(...mapped.cues);filteredCues.push(...mapped.filtered);timingEvidence.push(...mapped.timingEvidence);
    }
    await writeFile(resolve(jobRoot,'evidence','subtitle-boundary-processing.json'),JSON.stringify({contractVersion:'1.1.0',editingJobId:pkg.editingJobId,timingAuthority:'WHISPER_CPP_TOKEN_LEVEL_DTW_TIMESTAMP',alignmentPolicy:'DTW_SOURCE_TIME_PLUS_EDITING_PLAN_TIMELINE_START',endRule:'BOUNDED_TEXT_DURATION_CAPPED_20_MS_BEFORE_NEXT_DTW_ONSET_AND_AT_SOURCE_END',transcriptModified:false,policy:'FILTER_NON_POSITIVE_DURATION_AFTER_CLIP_BOUNDARY',retainedCueCount:cues.length,filteredCueCount:filteredCues.length,filteredCues,timingEvidence},null,2),'utf8');
    return SubtitleTrackV1Schema.parse({contractVersion:'1.0.0',trackId:randomUUID(),editingJobId:pkg.editingJobId,language,source:'WHISPER_CPP',whisperVersion:this.config.whisperCppVersion??'1.5.5',model:pkg.subtitleConfiguration.whisperModel,transcriptText:transcripts.join('\n\n'),cues,humanReviewRequired:true});
  }
  private renderProps(pkg:EditingPackageV1,staged:Map<string,string>,publicRoot:string,cues:Array<{cueId:string;rawAssetVersionId:string;text:string;timelineStartMs:number;timelineEndMs:number}>){const clips=pkg.edl.map((decision)=>({assetVersionId:decision.rawAssetVersionId,src:portable(publicRoot,staged.get(decision.rawAssetVersionId)!),startFrame:Math.round(decision.sourceInSeconds*pkg.render.fps),endFrame:Math.round(decision.sourceOutSeconds*pkg.render.fps),timelineStartFrame:Math.round(decision.timelinePositionSeconds*pkg.render.fps),durationFrames:Math.round((decision.sourceOutSeconds-decision.sourceInSeconds)*pkg.render.fps),volume:decision.audio.preserveSourceAudio?decision.audio.volume:0,transitionFrames:decision.transition.type==='FADE'?decision.transition.durationFrames:0}));const durationInFrames=Math.max(...clips.map((clip)=>clip.timelineStartFrame+clip.durationFrames));const phrases=groupWhisperWordsIntoPhrases(cues);return {fps:pkg.render.fps,width:pkg.render.width,height:pkg.render.height,durationInFrames,clips,subtitles:phrases.map((phrase)=>({phraseId:phrase.phraseId,text:phrase.text,startFrame:Math.round(phrase.startMs*pkg.render.fps/1000),endFrame:Math.round(phrase.endMs*pkg.render.fps/1000),tokens:phrase.tokens.map((token)=>({text:token.text,startFrame:Math.round(token.fromMs*pkg.render.fps/1000),endFrame:Math.round(token.toMs*pkg.render.fps/1000)}))})),renderProfile:pkg.renderProfile,cta:pkg.render.ctaText?{text:pkg.render.ctaText,durationFrames:Math.round(pkg.render.ctaDurationSeconds*pkg.render.fps)}:null};}
}
