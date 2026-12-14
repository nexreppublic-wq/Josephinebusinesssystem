import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  formatAdsValidationLog,
  safePersistedAdsValidationFailure,
} from "../../core/diagnostics/ads-validation-diagnostic.js";
import { taskDetailMarkup } from "../../apps/dashboard/public/task-detail.js";

test("Ads validation diagnostics expose only fixed codes, validator and safe field names", () => {
  const failure = safePersistedAdsValidationFailure({
    adsValidation: {
      validator: "ADS_EFFECTIVE_INPUT_CONTRACT",
      reasonCode: "RESOLVED_FIELD_REPORTED_MISSING",
      normalizedFields: ["tracking_configuration", "secret_value", "tracking_configuration"],
      authorityDigest: "do-not-log-this-digest",
      providerOutput: "do-not-log-provider-output",
    },
  });
  assert.deepEqual(failure, {
    stage: "ADS_OUTPUT_VALIDATION",
    code: "RESOLVED_FIELD_REPORTED_MISSING",
    validator: "ADS_EFFECTIVE_INPUT_CONTRACT",
    fields: ["tracking_configuration"],
  });
  const line = formatAdsValidationLog(failure!, { taskId: randomUUID(), runId: randomUUID() });
  assert.match(line, /^STUDENT_ADS_VALIDATION_FAILED /);
  assert.match(line, /RESOLVED_FIELD_REPORTED_MISSING/);
  assert.match(line, /tracking_configuration/);
  assert.doesNotMatch(line, /secret_value|do-not-log|provider-output/);
});

test("Ads domain validation diagnostics expose fixed schema failure and normalized fields", () => {
  const failure = safePersistedAdsValidationFailure({
    adsDomainValidation: {
      validator: "ADS_SETUP_PACKAGE_DOMAIN_SCHEMA",
      reasonCode: "ADS_OUTPUT_SCHEMA_INVALID",
      checklistFindings: [
        { normalizedFieldKey: "cta_destination", note: "secret narrative" },
        { normalizedFieldKey: "not_allowed" },
      ],
    },
  });
  assert.deepEqual(failure, {
    stage: "ADS_OUTPUT_VALIDATION",
    code: "ADS_OUTPUT_SCHEMA_INVALID",
    validator: "ADS_SETUP_PACKAGE_DOMAIN_SCHEMA",
    fields: ["cta_destination"],
  });
  assert.equal(safePersistedAdsValidationFailure({
    adsDomainValidation: { validator: "UNKNOWN", reasonCode: "ADS_OUTPUT_SCHEMA_INVALID" },
  }), null);
});

test("Task detail shows fixed Ads validation diagnostics without adding recovery or retry controls", () => {
  const html = taskDetailMarkup({
    id: randomUUID(), campaignId: randomUUID(), campaignName: "Synthetic Campaign",
    assignedAgentId: "ads-specialist", status: "BLOCKED", canRun: false,
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
    priority: "NORMAL", blockers: [], upstream: [],
    latestAdsValidationFailure: {
      stage: "ADS_OUTPUT_VALIDATION", code: "ADS_OUTPUT_SCHEMA_INVALID",
      validator: "ADS_SETUP_PACKAGE_DOMAIN_SCHEMA", fields: ["cta_destination"],
    },
  }, {
    language: "zh", t: (value: string) => value, taskDisplayName: () => "AI 广告投手",
    employeeName: () => "AI 广告投手", fmtDate: (value: string) => value,
    pill: (value: string) => value,
  } as any);
  assert.match(html, /ADS_OUTPUT_VALIDATION \/ ADS_OUTPUT_SCHEMA_INVALID/);
  assert.match(html, /ADS_SETUP_PACKAGE_DOMAIN_SCHEMA/);
  assert.match(html, /转化目的地/);
  assert.doesNotMatch(html, /data-authorize-ads-timeout|data-authorize-missing-input|data-run-task/);
});

for (const code of ["ADS_HUMAN_INPUT_UPSTREAM_CONFLICT", "HUMAN_INPUT_CONFLICT"] as const) {
  test(`Task detail gives ${code} diagnostic precedence over legacy authority recovery`, () => {
    const html = taskDetailMarkup({
      id: randomUUID(), campaignId: randomUUID(), campaignName: "Synthetic Campaign",
      assignedAgentId: "ads-specialist", status: "BLOCKED", canRun: false,
      createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
      priority: "NORMAL", blockers: [], upstream: [], requiresRealResumeAuthorization: true,
      missingInputRequest: { resolved: true },
      inputAuthorityFailure: code === "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT"
        ? { code, fields: ["tracking_configuration"] } : null,
      latestAdsValidationFailure: {
        stage: "ADS_OUTPUT_VALIDATION", code,
        validator: "ADS_EFFECTIVE_INPUT_CONTRACT", fields: ["tracking_configuration"],
      },
    }, {
      language: "zh", t: (value: string) => value, taskDisplayName: () => "AI 广告投手",
      employeeName: () => "AI 广告投手", fmtDate: (value: string) => value,
      pill: (value: string) => value,
    } as any);
    assert.match(html, new RegExp(`ADS_OUTPUT_VALIDATION / ${code}`));
    assert.match(html, /ADS_EFFECTIVE_INPUT_CONTRACT/);
    assert.match(html, /追踪配置/);
    assert.doesNotMatch(html, /data-authorize-ads-timeout|data-authorize-missing-input|data-run-task/);
  });
}

test("Task detail exposes controlled resume only after backend revalidates the persisted Ads conflict", () => {
  const html = taskDetailMarkup({
    id: randomUUID(), campaignId: randomUUID(), campaignName: "Synthetic Campaign",
    assignedAgentId: "ads-specialist", status: "BLOCKED", canRun: false,
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
    priority: "NORMAL", blockers: [], upstream: [], requiresRealResumeAuthorization: true,
    authorizedBlockedRecoveryReady: true, missingInputRequest: { resolved: true },
    inputAuthorityFailure: null,
    latestAdsValidationFailure: {
      stage: "ADS_OUTPUT_VALIDATION", code: "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT",
      validator: "ADS_EFFECTIVE_INPUT_CONTRACT", fields: ["creative_paid_ads_authorization"],
    },
  }, {
    language: "zh", t: (value: string) => value, taskDisplayName: () => "AI 广告投手",
    employeeName: () => "AI 广告投手", fmtDate: (value: string) => value,
    pill: (value: string) => value,
  } as any);
  assert.match(html, /data-authorize-missing-input/);
  assert.match(html, /授权会绑定当前Task、原Run及已保存答案摘要；不会立即调用Provider/);
  assert.doesNotMatch(html, /ADS_OUTPUT_VALIDATION \/ ADS_HUMAN_INPUT_UPSTREAM_CONFLICT/);
  assert.doesNotMatch(html, /data-run-task|data-authorize-ads-timeout/);
});
