import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {SqlTaskService} from '../tasks/services/sql-task.service.js';
import type {ApplicationDatabase} from '../../database/database.js';
import type {AssetService} from './asset-service.js';
import {AdsAssetError,AdvertisingAssetSelectionSchema,validateAdvertisingAsset} from './ads-asset-reference.js';

export class AdsAssetSelectionService {
 constructor(private readonly db:ApplicationDatabase,private readonly assets:AssetService,private readonly now:()=>string=()=>new Date().toISOString()){}
 async useForCampaign(versionId:string,raw:unknown){
  const p=z.object({campaignId:z.uuid(),confirmed:z.literal(true)}).strict().parse(raw);
  return this.db.transaction(async tx=>{
   const campaign=(await tx.query<any>("SELECT * FROM campaigns WHERE id=$1 AND status IN('DRAFT','ACTIVE') AND COALESCE(metadata->>'cleanupArchived','false')<>'true' FOR UPDATE",[p.campaignId])).rows[0];
   if(!campaign)throw new AdsAssetError('ASSOCIATION_INVALID');
   const {reference}=await validateAdvertisingAsset(tx,versionId,p.campaignId,true);
   if(reference.storage_reference.adapter!==this.assets.storage.name||!await this.assets.storage.exists(reference.storage_reference.object_key))throw new AdsAssetError('ADS_ASSET_MISSING');
   const old=campaign.metadata.advertisingAssetSelection;
   if(old){if(old.reference?.asset_version_id!==versionId)throw new AdsAssetError('ADS_SELECTION_LOCKED');return {campaignId:campaign.id,selection:old,agentExecuted:false};}
   const selection=AdvertisingAssetSelectionSchema.parse({contractVersion:'1.0.0',asset_id:reference.asset_id,asset_version:reference.file_version,reference,confirmedBy:'dashboard-owner',confirmedAt:new Date().toISOString()});
   await tx.query("UPDATE campaigns SET metadata=metadata||$2::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1",[campaign.id,JSON.stringify({advertisingAssetSelection:selection})]);
   return {campaignId:campaign.id,selection,agentExecuted:false};
  });
 }
 async prepareAds(versionId:string,raw:unknown){
  const p=z.object({campaignId:z.uuid(),confirmed:z.literal(true)}).strict().parse(raw);
  return this.db.transaction(async tx=>{
   const c=(await tx.query<any>("SELECT * FROM campaigns WHERE id=$1 AND status IN('DRAFT','ACTIVE') AND COALESCE(metadata->>'cleanupArchived','false')<>'true' FOR UPDATE",[p.campaignId])).rows[0];
   const selection=AdvertisingAssetSelectionSchema.safeParse(c?.metadata.advertisingAssetSelection);
   if(!selection.success||selection.data.reference.asset_version_id!==versionId)throw new AdsAssetError('ADS_ASSET_MISSING');
   const actual=await validateAdvertisingAsset(tx,versionId,c.id,true);
   if(JSON.stringify(actual.reference)!==JSON.stringify(selection.data.reference))throw new AdsAssetError('ADS_ASSET_CHANGED');
   if(!await this.assets.storage.exists(actual.reference.storage_reference.object_key))throw new AdsAssetError('ADS_ASSET_MISSING');
   const stage=(await tx.query<any>("SELECT * FROM campaign_stages WHERE campaign_id=$1 AND stage_key='ads-setup' FOR UPDATE",[c.id])).rows[0];
   if(!stage)throw new AdsAssetError('ADS_TASK_NOT_SELECTABLE');
   const existing=(await tx.query<any>('SELECT * FROM tasks WHERE campaign_stage_id=$1 FOR UPDATE',[stage.id])).rows[0];
   if(existing){
    const old=existing.input?.confirmedTaskFacts?.selectedAdvertisingAsset;
    if(old?.reference?.asset_version_id===versionId)return {taskId:existing.id,campaignId:c.id,agentExecuted:false,requiresHumanGenerationAuthorization:true};
    if(old||!['TODO','READY','BLOCKED'].includes(existing.status))throw new AdsAssetError('ADS_SELECTION_LOCKED');
    await tx.query('UPDATE tasks SET input=$2::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1',[existing.id,JSON.stringify({...existing.input,confirmedTaskFacts:{...existing.input.confirmedTaskFacts,advertisingAssetRequired:true,selectedAdvertisingAsset:selection.data}})]);
    return {taskId:existing.id,campaignId:c.id,agentExecuted:false,requiresHumanGenerationAuthorization:true};
   }
   const now=this.now(),taskId=randomUUID();
   await new SqlTaskService(tx).create({schemaVersion:'1.0.0',id:taskId,campaignId:c.id,campaignStageId:stage.id,assignedAgentId:'ads-specialist',title:'Create Ads Setup Package',
    status:'BLOCKED',priority:'NORMAL',input:{phase:'ADS',taskType:'ads-setup-package',request:c.objective,confirmedTaskFacts:{advertisingAssetRequired:true,selectedAdvertisingAsset:selection.data}},
    metadata:{preparedFromContentLibrary:true,requiresHumanGenerationAuthorization:true},createdAt:now,updatedAt:now});
   return {taskId,campaignId:c.id,agentExecuted:false,requiresHumanGenerationAuthorization:true,waitingForApprovedUpstream:true};
  });
 }
 async linkCampaign(versionId:string,raw:unknown){
  const p=z.object({campaignId:z.uuid(),confirmed:z.literal(true)}).strict().parse(raw);
  await this.db.transaction(async tx=>{
   const a=(await tx.query<any>('SELECT r.campaign_id,m.status,m.is_current FROM asset_references r JOIN asset_media_details m ON m.asset_reference_id=r.id WHERE r.id=$1 FOR UPDATE OF r,m',[versionId])).rows[0];
   if(!a||!a.is_current||!['UPLOADED','REVISION_REQUIRED'].includes(a.status)||a.campaign_id)throw new AdsAssetError('ADS_ASSET_LINK_BLOCKED');
   if(!(await tx.query("SELECT id FROM campaigns WHERE id=$1 AND COALESCE(metadata->>'cleanupArchived','false')<>'true'",[p.campaignId])).rowCount)throw new AdsAssetError('ASSOCIATION_INVALID');
   await tx.query('UPDATE asset_references SET campaign_id=$2 WHERE id=$1',[versionId,p.campaignId]);
  });return {linked:true,assetVersionId:versionId,agentExecuted:false};
 }
 async select(versionId:string,raw:unknown){
  const p=z.object({taskId:z.uuid(),confirmed:z.literal(true)}).strict().parse(raw);
  return this.db.transaction(async tx=>{
   const t=(await tx.query<any>(`SELECT t.* FROM tasks t JOIN campaigns c ON c.id=t.campaign_id WHERE t.id=$1
    AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true' FOR UPDATE OF t`,[p.taskId])).rows[0];
   if(!t||t.assigned_agent_id!=='ads-specialist'||!['TODO','READY','BLOCKED'].includes(t.status)||t.input?.taskType!=='ads-setup-package')throw new AdsAssetError('ADS_TASK_NOT_SELECTABLE');
   const {reference}=await validateAdvertisingAsset(tx,versionId,t.campaign_id,true);
   if(reference.storage_reference.adapter!==this.assets.storage.name||!await this.assets.storage.exists(reference.storage_reference.object_key))throw new AdsAssetError('ADS_ASSET_MISSING');
   const selection=AdvertisingAssetSelectionSchema.parse({contractVersion:'1.0.0',asset_id:reference.asset_id,asset_version:reference.file_version,
    reference,confirmedAt:new Date().toISOString(),confirmedBy:'dashboard-owner'});
   const old=t.input.confirmedTaskFacts?.selectedAdvertisingAsset;
   if(old){if(old.reference?.asset_version_id!==versionId)throw new AdsAssetError('ADS_SELECTION_LOCKED');return {taskId:t.id,selection:old,agentExecuted:false};}
   const input={...t.input,confirmedTaskFacts:{...t.input.confirmedTaskFacts,advertisingAssetRequired:true,selectedAdvertisingAsset:selection}};
   await tx.query('UPDATE tasks SET input=$2::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1',[t.id,JSON.stringify(input)]);
   return {taskId:t.id,selection,agentExecuted:false};
  });
 }
}
