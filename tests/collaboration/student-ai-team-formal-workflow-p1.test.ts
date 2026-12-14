import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { CampaignBriefPayloadV1Schema } from "../../agents/marketing-manager/output-schema/v1/campaign-brief.schema.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { marketingCampaignBriefProviderSchema } from "../../core/agent-runtime/providers/provider-structured-output.schemas.js";
import {
  attachFormalWorkflowFailure,
  enrichFormalWorkflowFailure,
  formalWorkflowFailureDiagnostic,
} from "../../core/collaboration/formal-workflow-failure.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { campaignBrief } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

async function providerSchema() {
  const approved=JSON.parse(await readFile(new URL(
    "../../agents/marketing-manager/output-schema/source/campaign/CAMPAIGN-BRIEF-SCHEMA.json",
    import.meta.url,
  ),"utf8")) as Record<string,unknown>;
  return marketingCampaignBriefProviderSchema(approved);
}

test("Student Campaign Brief Provider contract keeps channels and formats non-empty", async () => {
  const schema=await providerSchema();
  const properties=schema.properties as Record<string,Record<string,unknown>>;
  assert.equal(properties.channels?.minItems,1);
  assert.equal(properties.formats?.minItems,1);
  assert.equal(properties.confirmed_claims?.minItems,undefined);
  const valid=campaignBrief("student-cloud-p1");
  assert.equal(CampaignBriefPayloadV1Schema.safeParse(valid).success,true);
  assert.equal(CampaignBriefPayloadV1Schema.safeParse({...valid,channels:[]}).success,false);
  assert.equal(CampaignBriefPayloadV1Schema.safeParse({...valid,formats:[]}).success,false);
});

test("Student formal-workflow diagnostics keep fixed post-response stages without content", () => {
  const invalid=CampaignBriefPayloadV1Schema.safeParse({...campaignBrief("invalid"),channels:[]});
  assert.equal(invalid.success,false);
  const schemaError=invalid.error;
  attachFormalWorkflowFailure(schemaError,{stage:"OUTPUT_SCHEMA_VALIDATION",code:"OUTPUT_SCHEMA_VALIDATION_FAILED"});
  enrichFormalWorkflowFailure(schemaError,{httpAttempted:true,providerHttpStatus:200,providerModel:"gpt-6-luna"});
  assert.deepEqual(formalWorkflowFailureDiagnostic(schemaError),{
    stage:"OUTPUT_SCHEMA_VALIDATION",code:"OUTPUT_SCHEMA_VALIDATION_FAILED",httpAttempted:true,
    providerHttpStatus:200,providerModel:"gpt-6-luna",validationFieldPath:"channels",
  });
  const parseError=new Error("synthetic body must never enter diagnostics");
  enrichFormalWorkflowFailure(parseError,{providerErrorCode:"MALFORMED_STRUCTURED_OUTPUT",httpAttempted:true,
    providerHttpStatus:200,providerModel:"gpt-6-luna"});
  const diagnostic=formalWorkflowFailureDiagnostic(parseError);
  assert.deepEqual(diagnostic,{stage:"PROVIDER_RESPONSE_PARSE",code:"MALFORMED_STRUCTURED_OUTPUT",
    httpAttempted:true,providerHttpStatus:200,providerModel:"gpt-6-luna",validationFieldPath:null});
  assert.equal(JSON.stringify(diagnostic).includes("synthetic body"),false);
});

test("Student workflow persistence failure creates no partial output or Approval", async () => {
  const database=await createTestDatabase();
  try {
    const base=await createBaseWorkflow(database);
    let transactionNumber=0;
    const wrapped:ApplicationDatabase={
      query:database.query.bind(database),exec:database.exec.bind(database),close:database.close.bind(database),
      transaction:async work=>{
        transactionNumber++;
        if(transactionNumber===2)throw new Error("SYNTHETIC_PERSISTENCE_FAILURE");
        return database.transaction(work);
      },
    };
    const engine=new WorkflowEngineV1(wrapped,{now:()=>TEST_NOW});
    let failure:unknown;
    try { await engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent()); }
    catch(error){failure=error;}
    assert.ok(failure);
    assert.deepEqual(formalWorkflowFailureDiagnostic(failure),{
      stage:"WORKFLOW_PERSISTENCE",code:"WORKFLOW_PERSISTENCE_FAILED",httpAttempted:null,
      providerHttpStatus:null,providerModel:null,validationFieldPath:null,
    });
    const counts=(await database.query<{outputs:number;approvals:number}>(
      "SELECT (SELECT count(*)::int FROM agent_outputs WHERE task_id=$1) outputs,(SELECT count(*)::int FROM approvals WHERE campaign_id=$2) approvals",
      [base.marketingTaskId,base.campaign.campaignId],
    )).rows[0];
    assert.deepEqual(counts,{outputs:0,approvals:0});
  } finally { await database.close(); }
});

test("Student Campaign UI uses actual workflow keys and labels Sales as outside this workflow", async () => {
  const app=await readFile(new URL("../../apps/dashboard/public/app.js",import.meta.url),"utf8");
  assert.match(app,/\["campaign-brief", "stage\.strategy"\]/);
  assert.match(app,/\["creative-package", "stage\.creative"\]/);
  assert.match(app,/\["ads-setup", "stage\.ads"\]/);
  assert.match(app,/status\.notInWorkflow/);
  assert.doesNotMatch(app,/t\("campaign\.salesNotice"\)/);
  assert.doesNotMatch(app,/\["marketing-strategy", "stage\.strategy"\]/);
  assert.doesNotMatch(app,/\["brand-creative", "stage\.creative"\]/);
});
