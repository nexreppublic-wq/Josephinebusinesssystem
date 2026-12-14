import {z} from 'zod';
import type {SqlExecutor} from '../../database/database.js';
import {ApprovedAssetReferenceSchema} from '../../schemas/asset/v1/media-asset.schema.js';

export class AdsAssetError extends Error {
 constructor(readonly code:string){super('Advertising asset validation failed.');}
}
export const AdvertisingAssetSelectionSchema=z.object({
 contractVersion:z.literal('1.0.0'),asset_id:z.uuid(),asset_version:z.number().int().positive(),
 reference:ApprovedAssetReferenceSchema,confirmedAt:z.iso.datetime({offset:true}),confirmedBy:z.literal('dashboard-owner'),
}).strict().refine(v=>v.asset_id===v.reference.asset_id&&v.asset_version===v.reference.file_version);

/** Database-owned eligibility; callers never supply rights flags as proof. */
export async function validateAdvertisingAsset(sql:SqlExecutor,versionId:string,campaignId:string,lock=false){
 const result=await sql.query<any>(`SELECT r.*,m.*,a.status AS approval_status,a.decided_at::text AS approved_at
 FROM asset_references r JOIN asset_media_details m ON m.asset_reference_id=r.id
 LEFT JOIN approvals a ON a.id=m.approval_id AND a.subject_type='ASSET' AND a.subject_id=r.id
 LEFT JOIN campaigns c ON c.id=r.campaign_id
 WHERE r.id=$1 AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true' ${lock?'FOR SHARE OF r,m':''}`,[versionId]);
 const a=result.rows[0];
 if(!a)throw new AdsAssetError('ADS_ASSET_MISSING');
 if(a.campaign_id&&a.campaign_id!==campaignId)throw new AdsAssetError('ASSOCIATION_INVALID');
 if(!(await sql.query("SELECT id FROM campaigns WHERE id=$1 AND COALESCE(metadata->>'cleanupArchived','false')<>'true'",[campaignId])).rowCount)throw new AdsAssetError('ASSOCIATION_INVALID');
 if(a.status!=='APPROVED'||a.approval_status!=='APPROVED')throw new AdsAssetError('ADS_ASSET_NOT_APPROVED');
 if(!a.rights_confirmed)throw new AdsAssetError('RIGHTS_MISSING');
 if(!a.paid_ads_allowed)throw new AdsAssetError('PAID_ADS_RIGHTS_REQUIRED');
 if(a.consent_required&&(!a.consent_confirmed||!a.rights_notes.trim()))throw new AdsAssetError('CONSENT_MISSING');
 return {row:a,reference:ApprovedAssetReferenceSchema.parse({contract_version:'1.0.0',asset_id:a.asset_id,
  asset_version_id:a.id,asset_type:a.kind,storage_reference:{adapter:a.storage_adapter,object_key:a.object_key},
  campaign_id:campaignId,source:a.source,rights_status:'VERIFIED',paid_ads_allowed:true,
  approval_id:a.approval_id,approved_at:new Date(a.approved_at).toISOString(),file_version:a.version,checksum_sha256:a.checksum_sha256})};
}

/** Legacy Tasks without asset-selection context retain their existing contracts. */
export async function selectedAdvertisingAsset(sql:SqlExecutor,taskId:string,campaignId:string,lock=false){
 const task=(await sql.query<any>(`SELECT input FROM tasks WHERE id=$1 AND campaign_id=$2 ${lock?'FOR UPDATE':''}`,[taskId,campaignId])).rows[0];
 const facts=task?.input?.confirmedTaskFacts;
 if(!facts?.advertisingAssetRequired&&!facts?.selectedAdvertisingAsset)return null;
 const parsed=AdvertisingAssetSelectionSchema.safeParse(facts?.selectedAdvertisingAsset);
 if(!parsed.success)throw new AdsAssetError('ADS_ASSET_MISSING');
 const selection=parsed.data;
 const actual=await validateAdvertisingAsset(sql,selection.reference.asset_version_id,campaignId,lock);
 if(JSON.stringify(actual.reference)!==JSON.stringify(selection.reference))throw new AdsAssetError('ADS_ASSET_CHANGED');
 return {selection,...actual};
}
