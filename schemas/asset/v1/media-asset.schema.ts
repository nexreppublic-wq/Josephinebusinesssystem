import { z } from 'zod';
export const MediaAssetStatusSchema=z.enum(['UPLOADED','IN_REVIEW','APPROVED','REVISION_REQUIRED','ARCHIVED']);
export const MediaAssetExtensionV1Schema=z.object({
 assetId:z.uuid(),version:z.number().int().positive(),id:z.uuid(),campaignId:z.uuid().nullable(),
 kind:z.enum(['IMAGE','VIDEO']),filename:z.string().min(1),source:z.enum(['USER_UPLOADED','EXTERNAL_GENERATED','INTERNAL_RENDERED']),
 mediaRole:z.enum(['UNCLASSIFIED','RAW_VIDEO','EDITED_VIDEO','FINAL_MP4']).default('UNCLASSIFIED'),
 status:MediaAssetStatusSchema,approvalId:z.uuid().nullable(),creativeOutputId:z.uuid().nullable(),
 rights_confirmed:z.boolean(),consent_required:z.boolean(),consent_confirmed:z.boolean(),paid_ads_allowed:z.boolean(),
 is_current:z.boolean(),
}).passthrough();
export type MediaAssetExtensionV1=z.infer<typeof MediaAssetExtensionV1Schema>;
export const MediaUploadInputSchema = z.object({
 campaignId:z.uuid().nullable().default(null), requestId:z.uuid(), filename:z.string().min(1).max(240),
 source:z.enum(['USER_UPLOADED','EXTERNAL_GENERATED','INTERNAL_RENDERED']), sourceProvider:z.string().max(200).default(''),
 mediaRole:z.enum(['UNCLASSIFIED','RAW_VIDEO','EDITED_VIDEO','FINAL_MP4']).default('UNCLASSIFIED'),
 taskId:z.uuid().nullable().default(null), creativeOutputId:z.uuid().nullable().default(null),
 employeeId:z.string().max(100).nullable().default(null),
 rightsConfirmed:z.boolean(), consentRequired:z.boolean(), consentConfirmed:z.boolean(),
 paidAdsAllowed:z.boolean(), rightsNotes:z.string().max(2000).default(''),
 replaceId:z.uuid().nullable().default(null),
}).strict();
export type MediaUploadInput = z.infer<typeof MediaUploadInputSchema>;
export const FinalAssetReferenceV1Schema=z.object({
 contractVersion:z.literal('1.0.0'),assetId:z.uuid(),assetVersionId:z.uuid(),version:z.number().int().positive(),
 mediaRole:z.literal('FINAL_MP4'),storageReference:z.object({adapter:z.string(),objectKey:z.string()}).strict(),
 checksumSha256:z.string().regex(/^[a-f0-9]{64}$/),byteSize:z.number().int().positive(),
 humanProductionReview:z.object({approvalId:z.uuid(),status:z.enum(['PENDING','APPROVED','REVISION_REQUIRED'])}).strict(),
}).strict();
export type FinalAssetReferenceV1=z.infer<typeof FinalAssetReferenceV1Schema>;
export const ApprovedAssetReferenceSchema = z.object({
 contract_version:z.literal('1.0.0'), asset_id:z.uuid(), asset_version_id:z.uuid(),
 asset_type:z.enum(['IMAGE','VIDEO']), storage_reference:z.object({adapter:z.string(),object_key:z.string()}).strict(),
 campaign_id:z.uuid(), source:z.enum(['USER_UPLOADED','EXTERNAL_GENERATED','INTERNAL_RENDERED']),
 rights_status:z.literal('VERIFIED'), paid_ads_allowed:z.literal(true), approval_id:z.uuid(),approved_at:z.string(),
 file_version:z.number().int().positive(),checksum_sha256:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
