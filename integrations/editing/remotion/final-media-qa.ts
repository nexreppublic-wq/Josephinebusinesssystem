export interface FfprobeStream {
  codec_type?:string;
  codec_name?:string;
  pix_fmt?:string;
  color_range?:string;
  width?:number;
  height?:number;
  avg_frame_rate?:string;
  sample_rate?:string;
  channels?:number;
}

export interface FfprobeDocument {
  streams:FfprobeStream[];
  format:{format_name?:string;duration?:string};
}

export interface FinalMediaExpectation {
  width:number;
  height:number;
  fps:number;
  durationSeconds:number;
  audioSampleRate:number;
  audioChannels:number;
}

export interface NormalizationPlan {
  videoFilter:string;
  outputColorRange:'tv'|null;
  rangeConversion:'FULL_TO_LIMITED'|'NONE';
}

export interface DecodeEvidence {
  status:'PASS';
  exitCode:0;
  selectedStream:'0:v:0'|'0:a:0';
  sink:'OS_DISCARD';
  progress:'end';
  decodedFrames?:number;
  processedDurationMicros:number;
}

const finitePositive=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>0;

export function parseFfprobeDocument(output:string):FfprobeDocument {
  let parsed:unknown;
  try {parsed=JSON.parse(output);} catch {throw new Error('Final MP4 ffprobe failed: invalid JSON output.');}
  if(!parsed||typeof parsed!=='object'||!Array.isArray((parsed as any).streams)||!(parsed as any).format||typeof (parsed as any).format!=='object')throw new Error('Final MP4 ffprobe failed: incomplete probe document.');
  return parsed as FfprobeDocument;
}

export function selectMediaStreams(probe:FfprobeDocument){
  const video=probe.streams.find((stream)=>stream.codec_type==='video');
  const audio=probe.streams.find((stream)=>stream.codec_type==='audio');
  if(!video)throw new Error('Final MP4 ffprobe failed: video stream is missing.');
  if(!audio)throw new Error('Final MP4 ffprobe failed: audio stream is missing.');
  return {video,audio};
}

export function buildNormalizationPlan(provisional:FfprobeDocument):NormalizationPlan {
  const {video}=selectMediaStreams(provisional);
  const fullRange=video.color_range==='pc'||video.pix_fmt?.startsWith('yuvj')===true;
  if(video.pix_fmt?.startsWith('yuvj')&&video.color_range&&video.color_range!=='pc')throw new Error('Provisional video has contradictory JPEG pixel-format and color-range metadata.');
  return fullRange
    ? {videoFilter:'scale=in_range=pc:out_range=tv,format=yuv420p',outputColorRange:'tv',rangeConversion:'FULL_TO_LIMITED'}
    : {videoFilter:'format=yuv420p',outputColorRange:null,rangeConversion:'NONE'};
}

export function parseFrameRate(value:unknown):number {
  const parts=String(value??'').split('/').map(Number);
  const numerator=parts[0];const denominator=parts[1];
  const fps=numerator===undefined?Number.NaN:denominator===undefined?numerator:numerator/denominator;
  if(!finitePositive(fps))throw new Error('Final MP4 ffprobe failed: invalid frame rate.');
  return fps;
}

export function validateFinalMedia(input:{probe:FfprobeDocument;expected:FinalMediaExpectation;fileSize:number;sha256:string}){
  const {video,audio}=selectMediaStreams(input.probe);
  const fps=parseFrameRate(video.avg_frame_rate);
  const durationSeconds=Number(input.probe.format.duration);
  const audioSampleRate=Number(audio.sample_rate);
  const failures:string[]=[];
  if(!String(input.probe.format.format_name??'').split(',').includes('mp4'))failures.push('container must be MP4');
  if(video.codec_name!=='h264')failures.push('video codec must be h264');
  if(video.pix_fmt!=='yuv420p')failures.push('pixel format must be yuv420p');
  if(video.width!==input.expected.width)failures.push(`width must be ${input.expected.width}`);
  if(video.height!==input.expected.height)failures.push(`height must be ${input.expected.height}`);
  if(Math.abs(fps-input.expected.fps)>0.001)failures.push(`fps must be ${input.expected.fps}`);
  if(audio.codec_name!=='aac')failures.push('audio codec must be aac');
  if(audioSampleRate!==input.expected.audioSampleRate)failures.push(`audio sample rate must be ${input.expected.audioSampleRate}`);
  if(audio.channels!==input.expected.audioChannels)failures.push(`audio channels must be ${input.expected.audioChannels}`);
  const durationTolerance=Math.max(0.1,2/input.expected.fps);
  if(!finitePositive(durationSeconds)||Math.abs(durationSeconds-input.expected.durationSeconds)>durationTolerance)failures.push(`duration must be within ${durationTolerance.toFixed(3)} seconds of ${input.expected.durationSeconds}`);
  if(!Number.isInteger(input.fileSize)||input.fileSize<=0)failures.push('file size must be positive');
  if(!/^[a-f0-9]{64}$/.test(input.sha256))failures.push('SHA256 must be valid');
  if(failures.length)throw new Error(`Final MP4 media QA failed: ${failures.join('; ')}.`);
  return {video,audio,fps,durationSeconds,audioSampleRate};
}

export function validateDecodeProgress(kind:'video'|'audio',stdout:string):DecodeEvidence {
  const records=stdout.split(/\r?\n/).map((line)=>line.trim()).filter(Boolean);
  let progress='';let decodedFrames=0;let processedDurationMicros=0;
  for(const record of records){
    const separator=record.indexOf('=');if(separator<1)continue;
    const key=record.slice(0,separator);const value=record.slice(separator+1);
    if(key==='progress')progress=value;
    if(key==='frame')decodedFrames=Math.max(decodedFrames,Number(value)||0);
    if(key==='out_time_us'||key==='out_time_ms')processedDurationMicros=Math.max(processedDurationMicros,Number(value)||0);
  }
  if(progress!=='end')throw new Error(`Full ${kind} decode QA failed: stream did not reach the end.`);
  if(kind==='video'&&decodedFrames<=0)throw new Error('Full video decode QA failed: no frames were decoded.');
  if(processedDurationMicros<=0)throw new Error(`Full ${kind} decode QA failed: no media duration was decoded.`);
  return {status:'PASS',exitCode:0,selectedStream:kind==='video'?'0:v:0':'0:a:0',sink:'OS_DISCARD',progress:'end',...(kind==='video'?{decodedFrames}:{}),processedDurationMicros};
}

const assertPortableEvidencePath=(value:string)=>{
  if(!value||/^[A-Za-z]:[\\/]/.test(value)||value.startsWith('/')||value.startsWith('\\\\')||value.includes('..'))throw new Error('Final media QA evidence paths must be workspace-relative.');
  return value.replaceAll('\\','/');
};

export function buildFinalMediaEvidence(input:{
  provisionalPath:string;
  finalPath:string;
  normalization:NormalizationPlan;
  probe:FfprobeDocument;
  expected:FinalMediaExpectation;
  fileSize:number;
  sha256:string;
  videoDecode:DecodeEvidence;
  audioDecode:DecodeEvidence;
}){
  const qualified=validateFinalMedia({probe:input.probe,expected:input.expected,fileSize:input.fileSize,sha256:input.sha256});
  return {
    render:{status:'PASS' as const,rawRender:assertPortableEvidencePath(input.provisionalPath)},
    probe:{
      status:'PASS' as const,
      ffprobe:'PASS',
      normalization:{status:'PASS',input:assertPortableEvidencePath(input.provisionalPath),output:assertPortableEvidencePath(input.finalPath),videoEncoder:'libx264',pixelFormat:'yuv420p',audioEncoder:'aac',rangeConversion:input.normalization.rangeConversion},
      videoDecode:input.videoDecode,
      audioDecode:input.audioDecode,
      videoCodec:qualified.video.codec_name,
      pixelFormat:qualified.video.pix_fmt,
      audioCodec:qualified.audio.codec_name,
      durationSeconds:qualified.durationSeconds,
      width:qualified.video.width,
      height:qualified.video.height,
      fps:qualified.fps,
      audioSampleRate:qualified.audioSampleRate,
      audioChannels:qualified.audio.channels,
      fileSize:input.fileSize,
      sha256:input.sha256,
    },
    fullVideoDecode:'PASS' as const,
    fullAudioDecode:'PASS' as const,
    qaStatus:'TECHNICAL_PASS_HUMAN_REVIEW_REQUIRED' as const,
  };
}
