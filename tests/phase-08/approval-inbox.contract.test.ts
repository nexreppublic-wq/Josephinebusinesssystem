import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { approvalInboxContent, compactApprovalCard, pendingInboxItems, ApprovalInboxFilterRegistry } from "../../apps/dashboard/public/approval-inbox.js";

const rows = ["marketing-manager", "brand-ambassador", "ads-specialist", "ads-specialist"].map((agentId, index) => ({
  id: `approval-${index}`, agentId, outputType: index === 0 ? "campaign-brief" : index === 1 ? "creative-package" : "ads-setup-package",
  status: "PENDING", campaignName: "Original English Campaign <name>", requestedAt: `2026-09-16T${10 + index}:00:00+08:00`, versionNumber: 1,
  payload: { fullObjective: "DO_NOT_RENDER_PAYLOAD", hooks: ["DO_NOT_RENDER_HOOK"], scripts: ["DO_NOT_RENDER_SCRIPT"] },
}));

async function helpers(language: string) {
  const dict = JSON.parse(await readFile(new URL(`../../apps/dashboard/public/locales/${language}.json`, import.meta.url), "utf8"));
  return { t: (key: string, parameters: Record<string, unknown> = {}) => Object.entries(parameters).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), dict[key] || key),
    employeeName: (id: string) => id, fmtDate: (value: string) => value, pill: () => "Pending" };
}

test("four pending approvals produce four compact cards, newest first, no payload/raw data or decision buttons", async () => {
  const historical = { ...rows[0]!, id: "historical", status: "APPROVED", requestedAt: "2026-09-17T10:00:00+08:00" };
  const originals = JSON.stringify(rows);
  assert.deepEqual(pendingInboxItems([...rows, historical]).map(item => item.id), ["approval-3", "approval-2", "approval-1", "approval-0"]);
  for (const language of ["zh", "en"]) {
    const html = approvalInboxContent([...rows, historical], await helpers(language));
    assert.equal((html.match(/class="card approval-inbox-card"/g) || []).length, 4);
    assert.doesNotMatch(html, /DO_NOT_RENDER|data-decision|decision-note|<pre|<details|human-review|Create /);
    for (const row of rows) assert.ok(html.includes(`href="#/approvals/${row.id}"`));
    assert.ok(html.includes("Original English Campaign &lt;name&gt;"));
  }
  assert.equal(JSON.stringify(rows), originals);
});

test("All/Marketing/Brand/Ads filters show only matching pending summaries and can be extended", async () => {
  assert.equal(pendingInboxItems(rows, "all").length, 4);
  assert.equal(pendingInboxItems(rows, "marketing").length, 1);
  assert.equal(pendingInboxItems(rows, "brand").length, 1);
  assert.equal(pendingInboxItems(rows, "ads").length, 2);
  assert.equal(pendingInboxItems(rows, "unknown").length, 4);
  assert.deepEqual([...ApprovalInboxFilterRegistry.keys()], ["all", "marketing", "brand", "ads"]);
  for (const language of ["zh", "en"]) {
    const html = compactApprovalCard(rows[1], await helpers(language));
    assert.ok(html.includes(language === "zh" ? "创意方案包" : "Creative Package"));
    assert.ok(html.includes(language === "zh" ? "查看审批" : "Review"));
  }
});

test("routing confines the existing full renderer and approval decision binding to selected Detail; badges share fetched pending count", async () => {
  const source = await readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8");
  const start = source.indexOf("async function approvals("); const section = source.slice(start, source.indexOf("\nfunction contentCards", start));
  assert.match(section, /if \(selected\) bindApprovalDecisions/);
  assert.match(section, /selected \? approvalCard\(selected\)/);
  assert.match(section, /approvalInboxContent\(rows/);
  assert.match(section, /badge.textContent = pending/);
  assert.match(section, /approvals.pendingCount.*count: pending/);
  assert.match(source, /route === "approvals"\) await approvals\(id\)/);
});
