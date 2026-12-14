// Read-only inspection of one retained isolated validation database. No provider calls.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGliteDatabase } from "../database/dev/pglite-database.js";
import { assertNoSecrets } from "../core/agent-runtime/secret-guard.js";
const root=fileURLToPath(new URL("../",import.meta.url));
const name=process.argv[2];
if(!name||!/^phase-09-final-runtime-[0-9a-f-]{36}$/.test(name))throw new Error("Explicit isolated validation directory required.");
const secrets=[process.env.AI_PROVIDER_API_KEY,process.env.OPENAI_API_KEY].filter((s):s is string=>Boolean(s));
const db=await PGliteDatabase.persistent(resolve(root,"storage",name));
try {
  let scannedRows=0;
  for(const table of ["company_brains","company_brain_versions","campaigns","campaign_data_classifications","tasks","agent_outputs","agent_runs","agent_run_context_traces","approvals","handoffs","conversations","messages","routing_decisions","activity_events","deployment_configuration"]){
    const rows=await db.query<{value:string}>(`SELECT row_to_json(x)::text AS value FROM ${table} x`);
    for(const row of rows.rows){assertNoSecrets(row.value,"retained isolated validation data",secrets);scannedRows++;}
  }
  const runs=await db.query(`SELECT r.agent_id,r.status AS run_status,t.status AS task_status,r.error,
    (SELECT count(*)::int FROM agent_outputs o WHERE o.task_id=t.id) AS output_count,
    (SELECT count(*)::int FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE o.task_id=t.id) AS approval_count
    FROM agent_runs r JOIN tasks t ON t.id=r.task_id ORDER BY r.created_at`);
  const traces=await db.query(`SELECT x.agent_id,x.agent_package_version,x.company_brain_version_number,x.context_digest_sha256,
    c.metadata->>'working_language' AS working_language FROM agent_run_context_traces x JOIN campaigns c ON c.id=x.campaign_id ORDER BY x.created_at`);
  const counts=await db.query(`SELECT (SELECT count(*)::int FROM campaigns) AS campaigns,(SELECT count(*)::int FROM handoffs) AS handoffs,
    (SELECT count(*)::int FROM approvals WHERE status='PENDING') AS pending_approvals`);
  const report={secretScan:"PASS",scannedRows,runs:runs.rows,traces:traces.rows,counts:counts.rows[0],readOnly:true,realApiCalls:0,metaAction:"NONE",cleanup:false};
  assertNoSecrets(report,"inspection report",secrets);process.stdout.write(JSON.stringify(report,null,2)+"\n");
}finally{await db.close();}
