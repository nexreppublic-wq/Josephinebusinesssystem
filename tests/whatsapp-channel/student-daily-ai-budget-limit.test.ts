import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { OwnerAiDailyBudgetLedger } from "../../integrations/whatsapp-cloud/owner-ai-daily-budget.js";

// WABA settings page: the student sets a daily AI budget (USD 0.50-2.00). It can only lower
// the USD 2 hard cap, lives in its own file (the ledger format is unchanged) and never clears
// a stop that already happened today. Local files only.
test("student daily AI budget lowers the USD 2 cap, persists across days and fails closed", async () => {
  const root = await mkdtemp(join(process.cwd(), ".student-ai-budget-limit-"));
  try {
    let at = new Date("2026-10-27T03:00:00.000Z");
    const path = join(root, "budget.json");
    const budget = new OwnerAiDailyBudgetLedger(path, () => at);
    await budget.recover();
    assert.equal((await budget.status()).dailyLimitUsd, 2, "no limit file means the USD 2 hard cap");

    for (const bad of [2.01, 0.49, 1.005, Number.NaN, 0, -1]) {
      await assert.rejects(budget.setDailyLimit(bad), /OWNER_WABA_DAILY_AI_LIMIT_INVALID/, String(bad));
    }
    await assert.rejects(readFile(budget.limitPath, "utf8"), /ENOENT/, "an invalid value writes nothing");

    assert.equal((await budget.setDailyLimit(0.5)).dailyLimitUsd, 0.5);
    const first = await budget.reserve(0.25); await budget.settle(first, 0.2);
    const second = await budget.reserve(0.25); await budget.settle(second, 0.25);
    assert.equal((await budget.status()).spentUsd, 0.45);
    await assert.rejects(budget.reserve(0.25), /OWNER_WABA_DAILY_AI_BUDGET_EXCEEDED/, "0.45 + 0.25 is above the USD 0.50 budget");
    const stopped = await budget.status();
    assert.equal(stopped.halted, true);
    assert.equal(budget.admitted(), false);

    assert.equal((await budget.setDailyLimit(2)).halted, true, "raising the budget never clears today's stop");
    await assert.rejects(budget.reserve(0.25), /OWNER_WABA_DAILY_AI_BUDGET_EXCEEDED/);

    await budget.setDailyLimit(1.25);
    at = new Date("2026-10-28T03:00:00.000Z");
    const nextDay = await budget.status();
    assert.equal(nextDay.halted, false);
    assert.equal(nextDay.spentUsd, 0);
    assert.equal(nextDay.dailyLimitUsd, 1.25, "the student's budget carries over to the next day");
    const ledger = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(ledger).sort(), ["day", "halted", "hardLimitMicros", "noticeCode", "reservations",
      "spentMicros", "timeZone", "updatedAt", "version"], "the ledger file format is unchanged");
    assert.equal(ledger.hardLimitMicros, 2_000_000);

    await writeFile(budget.limitPath, "{not json", "utf8");
    await assert.rejects(budget.reserve(0.25), /OWNER_WABA_DAILY_AI_LIMIT_INVALID/, "a corrupt limit file refuses every reservation");
    await assert.rejects(budget.status(), /OWNER_WABA_DAILY_AI_LIMIT_INVALID/);
    await writeFile(budget.limitPath, JSON.stringify({ version: 1, dailyLimitMicros: 3_000_000, updatedAt: at.toISOString() }), "utf8");
    await assert.rejects(budget.reserve(0.25), /OWNER_WABA_DAILY_AI_LIMIT_INVALID/, "a hand-edited limit above USD 2 is refused");
    assert.equal((await budget.setDailyLimit(1)).dailyLimitUsd, 1, "saving a valid budget repairs the limit file");
    const repaired = await budget.reserve(0.25);
    assert.equal((await budget.settle(repaired, 0.1)).spentUsd, 0.1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
