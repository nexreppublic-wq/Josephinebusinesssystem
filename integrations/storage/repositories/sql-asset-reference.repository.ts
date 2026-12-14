import type {SqlExecutor} from '../../../database/database.js';
import {AssetReferenceV1Schema,type AssetReferenceV1} from '../../../schemas/asset/v1/asset-reference.schema.js';
import type {AssetReferenceRepository} from './asset-reference.repository.js';
export class SqlAssetReferenceRepository implements AssetReferenceRepository {
 constructor(private readonly sql:SqlExecutor){}
 private async rows(where:string,parameters:readonly unknown[]){return(await this.sql.query<Record<string,unknown>>(`SELECT id,schema_version AS "schemaVersion",campaign_id AS "campaignId",kind,storage_adapter AS "storageAdapter",object_key AS "objectKey",media_type AS "mediaType",byte_size::float8 AS "byteSize",checksum_sha256 AS "checksumSha256",metadata,created_at::text AS "createdAt" FROM asset_references ${where}`,parameters)).rows.map(row=>AssetReferenceV1Schema.parse({...row,createdAt:new Date(String(row.createdAt)).toISOString()}));}
 async findById(id:string){return(await this.rows('WHERE id=$1',[id]))[0]??null;}
 listByCampaign(id:string){return this.rows('WHERE campaign_id=$1 ORDER BY created_at',[id]);}
 async save(value:AssetReferenceV1){const r=AssetReferenceV1Schema.parse(value);await this.sql.query('INSERT INTO asset_references(id,schema_version,campaign_id,kind,storage_adapter,object_key,media_type,byte_size,checksum_sha256,metadata,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)',[r.id,r.schemaVersion,r.campaignId,r.kind,r.storageAdapter,r.objectKey,r.mediaType,r.byteSize,r.checksumSha256,JSON.stringify(r.metadata),r.createdAt]);}
}
