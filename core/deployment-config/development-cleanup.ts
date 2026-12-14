import { createHash } from "node:crypto";
import { z } from "zod";
import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";

const ClassifySchema=z.object({campaignIds:z.array(z.uuid()).min(1).max(100),
  classification:z.enum(["SYSTEM_REQUIRED","DEVELOPMENT_TEST","PREVIEW_DEMO","PRODUCTION_BUSINESS"]),humanConfirmed:z.literal(true)}).strict();
const CleanupSchema=z.object({campaignIds:z.array(z.uuid()).min(1).max(100),previewDigest:z.string().regex(/^[a-f0-9]{64}$/),humanConfirmed:z.literal(true)}).strict();
const digest=(rows:unknown)=>createHash("sha256").update(JSON.stringify(rows)).digest("hex");
export class DevelopmentCleanupService {
  constructor(readonly database:ApplicationDatabase) {}
  async preview(sql:SqlExecutor=this.database) {
    const rows=(await sql.query<{id:string;name:string;classification:string;archivedAt:string|null;[key:string]:unknown}>(`SELECT c.id,c.name,c.status,c.updated_at::text AS "updatedAt",
      COALESCE(d.classification,'UNCLASSIFIED') AS classification,d.archived_at::text AS "archivedAt",
      (SELECT count(*)::int FROM tasks WHERE campaign_id=c.id) AS tasks,
      (SELECT count(*)::int FROM agent_outputs WHERE campaign_id=c.id) AS outputs,
      (SELECT count(*)::int FROM approvals WHERE campaign_id=c.id) AS approvals,
      (SELECT count(*)::int FROM approvals WHERE campaign_id=c.id AND status='PENDING') AS "pendingApprovals",
      (SELECT count(*)::int FROM handoffs WHERE campaign_id=c.id) AS handoffs,
      (SELECT count(*)::int FROM agent_runs WHERE campaign_id=c.id) AS runs,
      (SELECT count(*)::int FROM conversations WHERE campaign_id=c.id) AS conversations,
      (SELECT max(created_at)::text FROM agent_runs WHERE campaign_id=c.id) AS "lastRunAt"
      FROM campaigns c LEFT JOIN campaign_data_classifications d ON d.campaign_id=c.id ORDER BY c.id`)).rows;
    return {rows:rows.map(row=>({...row,suggestedClassification:/development|runtime safety|responsible ai|smoke|e2e|test/i.test(row.name)?"DEVELOPMENT_TEST":"REQUIRES_HUMAN_CLASSIFICATION"})),
      previewDigest:digest(rows),mode:"RECOVERABLE_QUARANTINE",deletion:false,
      protected:["Agent Registry","Configuration","Company Brain","Migrations","Canonical Packages","Production Data"]};
  }
  async classify(input:unknown) {
    const value=ClassifySchema.parse(input);
    return this.database.transaction(async sql=>{
      for(const id of new Set(value.campaignIds)) {
        const row=await sql.query<{classification:string}>(`SELECT COALESCE(d.classification,'UNCLASSIFIED') AS classification FROM campaigns c
          LEFT JOIN campaign_data_classifications d ON d.campaign_id=c.id WHERE c.id=$1 FOR UPDATE OF c`,[id]);
        if(!row.rows[0]) throw new Error("Campaign not found.");
        if(["PRODUCTION_BUSINESS","SYSTEM_REQUIRED"].includes(row.rows[0].classification)) throw new Error("Protected data classification cannot be downgraded by cleanup.");
        await sql.query(`INSERT INTO campaign_data_classifications(campaign_id,classification,classified_by) VALUES($1,$2,'dashboard-human-reviewer')
          ON CONFLICT(campaign_id) DO UPDATE SET classification=$2,classified_at=CURRENT_TIMESTAMP
          WHERE campaign_data_classifications.archived_at IS NULL`,[id,value.classification]);
      }
      return this.preview(sql);
    });
  }
  async archive(input:unknown) {
    const value=CleanupSchema.parse(input);
    return this.database.transaction(async sql=>{
      // Freeze selected workflow rows while comparing the reviewed preview.
      for(const id of [...new Set(value.campaignIds)].sort()) {
        await sql.query("SELECT id FROM campaigns WHERE id=$1 FOR UPDATE",[id]);
        await sql.query("SELECT id FROM tasks WHERE campaign_id=$1 FOR UPDATE",[id]);
        await sql.query("SELECT id FROM approvals WHERE campaign_id=$1 FOR UPDATE",[id]);
      }
      const preview=await this.preview(sql);
      if(preview.previewDigest!==value.previewDigest) throw new Error("Cleanup preview changed. Review a fresh preview.");
      for(const id of new Set(value.campaignIds)) {
        const row=preview.rows.find(row=>row.id===id);
        if(!row||row.classification!=="DEVELOPMENT_TEST"||row.archivedAt) throw new Error("Only explicitly classified, active Development Test data can be quarantined.");
        const active=await sql.query("SELECT id FROM tasks WHERE campaign_id=$1 AND status='IN_PROGRESS'",[id]);
        if(active.rowCount) throw new Error("Wait for the running Task before cleanup.");
        await sql.query("UPDATE campaign_data_classifications SET archived_at=CURRENT_TIMESTAMP WHERE campaign_id=$1",[id]);
        await sql.query(`UPDATE campaigns SET metadata=metadata || '{"cleanupArchived":true}'::jsonb WHERE id=$1`,[id]);
      }
      return this.preview(sql);
    });
  }
  async restore(input:unknown) {
    const value=z.object({campaignIds:z.array(z.uuid()).min(1).max(100),humanConfirmed:z.literal(true)}).strict().parse(input);
    await this.database.transaction(async sql=>{
      for(const id of new Set(value.campaignIds)) {
        const row=await sql.query("UPDATE campaign_data_classifications SET archived_at=NULL WHERE campaign_id=$1 AND classification='DEVELOPMENT_TEST' RETURNING campaign_id",[id]);
        if(!row.rowCount) throw new Error("Only quarantined Development Test data can be restored.");
        await sql.query("UPDATE campaigns SET metadata=metadata-'cleanupArchived' WHERE id=$1",[id]);
      }
    });
    return this.preview();
  }
}
