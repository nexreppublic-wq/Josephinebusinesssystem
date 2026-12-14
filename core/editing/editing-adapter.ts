import type {EditingPackageV1} from '../../schemas/editing/v1/editing-package.schema.js';
import type {SubtitleTrackV1} from '../../schemas/editing/v1/subtitle-track.schema.js';

export interface EditingAssetSource {
  assetVersionId:string;
  filename:string;
  checksumSha256:string;
  stream():AsyncIterable<Uint8Array>;
}

export interface EditingExecution {
  finalPath:string;
  checksumSha256:string;
  byteSize:number;
  media:{durationSeconds:number;width:number;height:number;fps:number;codec:'h264';pixelFormat:'yuv420p';audioCodec:'aac';audioChannels:number;audioSampleRate:number};
  subtitleTrack:SubtitleTrackV1|null;
  evidence:{render:{status:'PASS';rawRender:string};probe:{status:'PASS';[key:string]:unknown};fullVideoDecode:'PASS';fullAudioDecode:'PASS';qaStatus:'TECHNICAL_PASS_HUMAN_REVIEW_REQUIRED'};
}

export interface EditingAdapter {
  execute(editingPackage:EditingPackageV1,assets:EditingAssetSource[]):Promise<EditingExecution>;
}
