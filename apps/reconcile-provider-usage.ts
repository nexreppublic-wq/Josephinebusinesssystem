// Offline audit only. No model calls and no Task resume / cleanup.
import { existsSync } from "node:fs";
import { PGliteDatabase } from "../database/dev/pglite-database.js";
import { openDevelopmentDatabase } from "../database/dev/context.js";
import { applyDevelopmentMigrations } from "../database/dev/migration-runner.js";
import { ProviderUsageService } from "../core/usage/provider-usage.service.js";
const db=await openDevelopmentDatabase();
try{
  const migration=await applyDevelopmentMigrations(db),service=new ProviderUsageService(db);
  const legacy=await service.importRunEvidence(db,"dashboard-runtime-db",null);
  const path="storage/phase-09-final-runtime-74127677-adf7-4907-9940-34aa434ed21c";let validation=0;
  if(existsSync(path)){const isolated=await PGliteDatabase.persistent(path);try{
    const provenance=await isolated.query("SELECT campaign_id FROM campaign_data_classifications WHERE classification='DEVELOPMENT_TEST'");
    if(provenance.rows.length!==1)throw new Error("Isolated validation provenance mismatch");
    validation=await service.importRunEvidence(isolated,"phase-09-final-runtime-validation",{category:"validation",purpose:"PHASE 09 FINAL RUNTIME VALIDATION"});
  }finally{await isolated.close();}}
  for(const key of ["initial-disposable-validation-restricted-attempt","initial-disposable-validation-network-enabled-attempt"]){
    await db.query("INSERT INTO provider_usage_reconciliation_issues(issue_key,detail) VALUES($1,$2) ON CONFLICT DO NOTHING",[key,"Unreconciled: earlier disposable validation attempt has no retained reliable per-call timestamp/token/cost evidence. Call count and amount unknown; do not treat as zero. Source: docs/PHASE-09-FINAL-REVIEW.md."]);
  }
  console.log(JSON.stringify({migration,imported:{legacy,validation},...await service.summary()},null,2));
}finally{await db.close();}
