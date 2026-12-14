import type {SqlExecutor} from '../../database/database.js';
export async function validRecordedRevision(sql:SqlExecutor,taskId:string,revision:any){
 if(revision?.state!=='REVISION_REQUESTED'||!revision.approvalId||!revision.previousOutputId||!revision.instruction?.trim())return false;
 const row=(await sql.query<any>(`SELECT a.status,a.decision_note,o.task_id FROM approvals a JOIN agent_outputs o ON a.subject_type='AGENT_OUTPUT' AND a.subject_id=o.id
 WHERE a.id=$1 AND o.id=$2 AND o.task_id=$3 AND a.campaign_id=o.campaign_id
 AND o.id=(SELECT latest.id FROM agent_outputs latest JOIN agent_runs r ON r.id=latest.agent_run_id WHERE latest.task_id=o.task_id ORDER BY r.attempt DESC,latest.created_at DESC,latest.id DESC LIMIT 1)`,[revision.approvalId,revision.previousOutputId,taskId])).rows[0];
 return Boolean(row?.status==='REQUEST_REVISION'&&row.decision_note?.trim()&&(row.decision_note===revision.instruction||row.decision_note===`Revision requested: ${revision.instruction}`));
}
