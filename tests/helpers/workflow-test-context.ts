import { randomUUID } from "node:crypto";

import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import {
  applyDevelopmentMigrations,
  applyPortableSeed,
} from "../../database/dev/migration-runner.js";
import { SqlCompanyBrainService } from "../../core/company-brain/services/sql-company-brain.service.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import { CompanyBrainV1Schema } from "../../schemas/company-brain/v1/company-brain.schema.js";

export const TEST_NOW = "2026-09-15T00:00:00+08:00";

async function enableInstalledTestAgents(database: PGliteDatabase) {
  await database.query(
    "UPDATE agent_registry SET status='LIVE', installed_at=CURRENT_TIMESTAMP WHERE agent_id IN ('marketing-manager','brand-ambassador','ads-specialist')",
  );
}

export async function createTestDatabase() {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  await enableInstalledTestAgents(database);
  return database;
}

export async function markTestOpenAIConnected(database: PGliteDatabase) {
  await database.query(
    `INSERT INTO openai_provider_connections(
      singleton,status,credential_source,credential_id,ciphertext,nonce,auth_tag,
      key_fingerprint_sha256,masked_hint,model_policy,last_tested_at,provider_response_id
    ) VALUES(true,'CONNECTED','LOCAL_ENCRYPTED_VAULT',$1,'dGVzdA==','dGVzdA==','dGVzdA==',$2,'key-...test','SYSTEM_ROUTING',CURRENT_TIMESTAMP,'resp_test_connection')
    ON CONFLICT(singleton) DO UPDATE SET status='CONNECTED',last_tested_at=CURRENT_TIMESTAMP,provider_response_id='resp_test_connection'`,
    [randomUUID(), "0".repeat(64)],
  );
}

export async function createBaseWorkflow(database: PGliteDatabase) {
  await enableInstalledTestAgents(database);
  const companyBrainId = randomUUID();
  await database.transaction(async (transaction) => {
    await new SqlCompanyBrainService(transaction).create(
      CompanyBrainV1Schema.parse({
        schemaVersion: "1.0.0",
        id: companyBrainId,
        displayName: "Example Company",
        defaultLocale: "en-SG",
        defaultTimezone: "Asia/Singapore",
        entries: [],
        metadata: {},
        createdAt: TEST_NOW,
        updatedAt: TEST_NOW,
      }),
    );
  });

  const engine = new WorkflowEngineV1(database, { now: () => TEST_NOW });
  const campaign = await engine.createCampaign({
    companyBrainId,
    name: "Example Campaign",
    objective: "Exercise the portable workflow contract.",
  });
  const marketingTaskId = await engine.createMarketingTask(campaign.campaignId);

  return { companyBrainId, campaign, marketingTaskId, engine };
}
