import type {ApplicationDatabase} from '../../database/database.js';
import {validRecordedRevision} from './revision-state.js';
export async function repairRecordedRevision(db:ApplicationDatabase,taskId:string,approvalId:string){
 return db.transaction(async tx=>{
  const t=(await tx.query<any>('SELECT * FROM tasks WHERE id=$1 FOR UPDATE',[taskId])).rows[0];
  const a=(await tx.query<any>('SELECT * FROM approvals WHERE id=$1 FOR UPDATE',[approvalId])).rows[0];
  if(a?.status==='REQUEST_REVISION'&&t?.status==='READY'&&t.metadata?.revision?.approvalId===approvalId)return {repaired:false,alreadyRepaired:true};
  const o=(await tx.query<any>('SELECT * FROM agent_outputs WHERE id=$1',[a?.subject_id])).rows[0];
  const latest=(await tx.query<any>('SELECT id FROM agent_outputs WHERE task_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1',[taskId])).rows[0];
  const stage=(await tx.query<any>('SELECT * FROM campaign_stages WHERE id=$1 FOR UPDATE',[t?.campaign_stage_id])).rows[0];
  if(a?.status==='REQUEST_REVISION'&&t?.status==='BLOCKED'&&stage?.status==='BLOCKED'&&!t.metadata?.missingInputRequest&&await validRecordedRevision(tx,taskId,t.metadata?.revision)){
    const failed=(await tx.query<any>('SELECT * FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1',[taskId])).rows[0];
    const safeMessages=['OpenAI Provider returned a service error.','OpenAI Provider request timed out.','OpenAI Provider rate limit was reached.'];
    if(failed?.status!=='FAILED'||!safeMessages.includes(failed.error?.message)||(await tx.query("SELECT id FROM agent_runs WHERE task_id=$1 AND status='RUNNING'",[taskId])).rowCount||(await tx.query('SELECT id FROM handoffs WHERE approval_id=$1',[approvalId])).rowCount)throw new Error('Recoverable revision failure evidence does not match.');
    await tx.query("UPDATE tasks SET status='READY',metadata=metadata||$2::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1",[taskId,JSON.stringify({revisionRetry:{failedRunId:failed.id,errorCode:failed.error.code,requiresExplicitHumanRun:true,repairedFromPersistentFailure:true}})]);
    await tx.query("UPDATE campaign_stages SET status='READY',updated_at=CURRENT_TIMESTAMP WHERE id=$1",[stage.id]);
    return {repaired:true,taskId,approvalId,previousOutputId:o.id,failedRunPreserved:failed.id};
  }
  if(!t||!a||!o||o.task_id!==taskId||latest?.id!==o.id||a.status!=='REJECTED'||a.subject_type!=='AGENT_OUTPUT'||a.decided_by?.id!=='dashboard-human-reviewer'||!a.decision_note?.startsWith('Revision requested: ')||t.status!=='IN_PROGRESS'||stage?.status!=='IN_PROGRESS'||a.campaign_id!==t.campaign_id||o.campaign_id!==t.campaign_id)throw new Error('Recorded revision repair preconditions do not match.');
  if((await tx.query("SELECT id FROM agent_runs WHERE task_id=$1 AND status='RUNNING'",[taskId])).rowCount||(await tx.query('SELECT id FROM handoffs WHERE approval_id=$1',[approvalId])).rowCount)throw new Error('Active execution or downstream handoff prevents repair.');
  const instruction=a.decision_note.slice('Revision requested: '.length);if(!instruction.trim())throw new Error('Recorded Human instruction is missing.');
  const evidence={...a.evidence,revisionRepair:{originalStatus:a.status,source:'recorded-dashboard-request-revision',repairedAt:new Date().toISOString()}};
  await tx.query("UPDATE approvals SET status='REQUEST_REVISION',evidence=$2::jsonb WHERE id=$1",[approvalId,JSON.stringify(evidence)]);
  await tx.query("UPDATE tasks SET status='READY',metadata=metadata||$2::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1",[taskId,JSON.stringify({revision:{state:'REVISION_REQUESTED',approvalId,previousOutputId:o.id,instruction,requestedAt:a.decided_at,legacyRepair:true}})]);
  await tx.query("UPDATE campaign_stages SET status='READY',updated_at=CURRENT_TIMESTAMP WHERE id=$1",[stage.id]);
  return {repaired:true,taskId,approvalId,previousOutputId:o.id};
 });
}
