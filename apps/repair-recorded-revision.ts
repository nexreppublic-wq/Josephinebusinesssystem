import {openDevelopmentDatabase} from '../database/dev/context.js';
import {repairRecordedRevision} from '../core/workflow-engine/repair-recorded-revision.js';
const [taskId,approvalId]=process.argv.slice(2);if(!taskId||!approvalId)throw new Error('Exact Task and Approval IDs required.');
const db=await openDevelopmentDatabase();try{
 const snapshot=async()=>JSON.stringify((await db.query('SELECT row_to_json(o) AS value FROM agent_outputs o WHERE task_id=$1 ORDER BY id',[taskId])).rows);
 const before=await snapshot(),counts=await db.query('SELECT (SELECT count(*) FROM agent_outputs) AS outputs,(SELECT count(*) FROM approvals) AS approvals,(SELECT count(*) FROM agent_runs) AS runs');
 console.log(await repairRecordedRevision(db,taskId,approvalId));
 if(before!==await snapshot()||JSON.stringify(counts.rows)!==JSON.stringify((await db.query('SELECT (SELECT count(*) FROM agent_outputs) AS outputs,(SELECT count(*) FROM approvals) AS approvals,(SELECT count(*) FROM agent_runs) AS runs')).rows))throw new Error('Record preservation verification failed.');
 console.log('V1 unchanged; Output / Approval / Run counts unchanged. No provider execution.');
}finally{await db.close();}
