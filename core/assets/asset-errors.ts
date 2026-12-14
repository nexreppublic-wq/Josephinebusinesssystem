import {ZodError} from 'zod';
import {AdsAssetError} from './ads-asset-reference.js';
// Only allowlisted facts cross the HTTP boundary. Never serialize raw exceptions.
export function assetErrorDetail(error:unknown,mime:string){
 if(error instanceof AdsAssetError)return {code:error.code,layer:'ADS_ASSET_ELIGIBILITY'};
 const message=error instanceof Error?error.message:'';
 const exact:Record<string,{code:string;layer:string}>={
  'Invalid filename.':{code:'FILENAME_INVALID',layer:'FILE_VALIDATION'},
  'Asset not found.':{code:'ADS_ASSET_MISSING',layer:'ASSET_LOOKUP'},
  'Unsupported file type or MIME mismatch.':{code:'FILE_TYPE_UNSUPPORTED',layer:'FILE_VALIDATION'},
  'Invalid file content.':{code:'FILE_CONTENT_INVALID',layer:'FILE_VALIDATION'},
  'File content does not match its type.':{code:'FILE_CONTENT_INVALID',layer:'FILE_VALIDATION'},
  'Image dimensions exceed the limit.':{code:'IMAGE_DIMENSIONS_EXCEEDED',layer:'FILE_VALIDATION'},
  'Usage rights must be confirmed.':{code:'RIGHTS_MISSING',layer:'RIGHTS_VALIDATION'},
  'Required consent must be confirmed.':{code:'CONSENT_MISSING',layer:'RIGHTS_VALIDATION'},
  'Required upstream consent cannot be disabled.':{code:'CONSENT_MISSING',layer:'RIGHTS_VALIDATION'},
  'Link a campaign before submitting for review.':{code:'CAMPAIGN_REQUIRED_FOR_REVIEW',layer:'RELATIONSHIP_VALIDATION'},
  'Asset is not eligible for Ads intake.':{code:'PAID_ADS_RIGHTS_REQUIRED',layer:'RIGHTS_VALIDATION'},
 };
 if(error instanceof ZodError)return{code:'METADATA_INVALID',layer:'METADATA_VALIDATION',fields:error.issues.map(i=>i.path.join('.'))};
 if(message==='File exceeds the permitted size.')return{code:mime==='video/mp4'?'VIDEO_TOO_LARGE':'IMAGE_TOO_LARGE',layer:'FILE_VALIDATION'};
 if(exact[message])return exact[message]!;
 if(['Campaign unavailable.','Task must belong to this campaign.','Creative Package must belong to this campaign.','Task must match the Creative Package.','Linked task or Creative Package requires its campaign.','Replacement requires a current active version in the same campaign.'].includes(message))return{code:'ASSOCIATION_INVALID',layer:'RELATIONSHIP_VALIDATION'};
 if(['EACCES','EPERM','ENOSPC','EROFS','EIO','ENOENT'].includes(String((error as NodeJS.ErrnoException|null)?.code)))return{code:'STORAGE_FAILED',layer:'STORAGE'};
 return{code:'OPERATION_FAILED',layer:'UNCLASSIFIED'};
}
