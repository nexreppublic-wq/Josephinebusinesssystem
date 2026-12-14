import {createReadStream} from 'node:fs';
import type {ApplicationDatabase} from '../../database/database.js';
import type {AssetService} from '../assets/asset-service.js';
import {EditingPackageV1Schema,type EditingPackageV1} from '../../schemas/editing/v1/editing-package.schema.js';
import {EditingResultV1Schema,type EditingResultV1} from '../../schemas/editing/v1/editing-result.schema.js';
import type {EditingAdapter,EditingAssetSource} from './editing-adapter.js';

export class EditingService {
  constructor(private readonly db:ApplicationDatabase,private readonly assets:AssetService,private readonly adapter:EditingAdapter){}

  async execute(input:unknown):Promise<EditingResultV1>{
    const pkg=EditingPackageV1Schema.parse(input);
    await this.verifyCreativeApproval(pkg);
    const sources=await this.verifyRawAssets(pkg);
    await this.db.query(`INSERT INTO editing_jobs(id,schema_version,campaign_id,creative_output_id,editing_package,status) VALUES($1,'1.0.0',$2,$3,$4::jsonb,'RUNNING')`,[pkg.editingJobId,pkg.campaignId,pkg.creativePackage.outputId,JSON.stringify(pkg)]);
    try {
      const execution=await this.adapter.execute(pkg,sources);
      const finalAsset=await this.assets.persistFinalMedia({editingJobId:pkg.editingJobId,campaignId:pkg.campaignId,creativeOutputId:pkg.creativePackage.outputId,filename:`brand-final-${pkg.editingJobId}.mp4`,body:createReadStream(execution.finalPath),technicalQa:execution.evidence});
      const result=EditingResultV1Schema.parse({contractVersion:'1.0.0',editingJobId:pkg.editingJobId,editingPackageId:pkg.editingPackageId,creativePackageId:pkg.creativePackage.outputId,finalAsset:{assetId:finalAsset.assetId,assetVersionId:finalAsset.assetVersionId,version:finalAsset.version,storageReference:finalAsset.storageReference},checksumSha256:finalAsset.checksumSha256,byteSize:finalAsset.byteSize,media:execution.media,subtitleTrack:execution.subtitleTrack,evidence:execution.evidence,humanProductionReview:finalAsset.humanProductionReview});
      await this.db.query(`UPDATE editing_jobs SET status='TECHNICAL_PASS',result=$2::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1`,[pkg.editingJobId,JSON.stringify(result)]);
      return result;
    } catch(error) {
      await this.db.query(`UPDATE editing_jobs SET status='FAILED',failure_message=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1`,[pkg.editingJobId,error instanceof Error?error.message:String(error)]);
      throw error;
    }
  }

  private async verifyCreativeApproval(pkg:EditingPackageV1){
    const result=await this.db.query<any>(`SELECT o.payload,a.id AS approval_id,a.status,a.decided_at FROM agent_outputs o JOIN approvals a ON a.subject_type='AGENT_OUTPUT' AND a.subject_id=o.id WHERE o.id=$1 AND o.campaign_id=$2 AND o.output_type='creative-package'`,[pkg.creativePackage.outputId,pkg.campaignId]);
    const row=result.rows[0];
    if(!row||row.status!=='APPROVED'||row.approval_id!==pkg.productionApproval.approvalId)throw new Error('Editing requires the exact Human-approved Creative Package revision.');
    if(Number(row.payload?.revision?.sequence)!==pkg.creativePackage.revisionSequence)throw new Error('Creative Package revision binding is stale.');
  }

  private async verifyRawAssets(pkg:EditingPackageV1):Promise<EditingAssetSource[]>{
    const sources:EditingAssetSource[]=[];
    for(const binding of pkg.rawAssets){
      const media=await this.assets.detail(binding.assetVersionId);
      if(media.assetId!==binding.assetId||media.version!==binding.version||media.checksum!==binding.checksumSha256||media.mediaType!=='video/mp4')throw new Error(`Raw Asset binding mismatch: ${binding.assetVersionId}`);
      if(media.mediaRole!=='RAW_VIDEO'||media.status!=='APPROVED'||media.approvalStatus!=='APPROVED'||media.approvalId!==binding.rightsApprovalId||!media.rights_confirmed||(media.consent_required&&!media.consent_confirmed))throw new Error(`Raw Asset is not approved for editing: ${binding.assetVersionId}`);
      if(!await this.assets.storage.exists(media.objectKey))throw new Error(`Raw Asset bytes are unavailable: ${binding.assetVersionId}`);
      sources.push({assetVersionId:binding.assetVersionId,filename:media.filename,checksumSha256:media.checksum,stream:()=>this.assets.storage.retrieve(media.objectKey)});
    }
    return sources;
  }
}
