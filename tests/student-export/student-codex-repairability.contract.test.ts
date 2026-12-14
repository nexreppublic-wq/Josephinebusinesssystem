import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("student Codex and Claude Code instructions share AGENTS and preserve controlled extensions", async () => {
  const [agents, claude, extensions] = await Promise.all([read("AGENTS.md"), read("CLAUDE.md"), read("EXTENSIONS_RULES.md")]);

  assert.match(agents, /Codex或Claude Code/);
  assert.match(claude, /唯一的工程规则来源/);
  assert.match(claude, /AGENTS\.md/);
  assert.doesNotMatch(claude, /不得修改License\/OTP|extensions\/booking\/pages\/index\.html/);
  assert.match(agents, /extensions\/booking\/pages\/index\.html/);
  assert.match(agents, /Restart[^\n]*不是[^\n]*Rollback/);
  assert.match(agents, /不得修改License\/OTP/);
  assert.match(extensions, /pages\//);
  assert.match(extensions, /api\//);
  assert.match(extensions, /employees\//);
  assert.match(extensions, /Host[^\n]*Owner session[^\n]*License[^\n]*CSRF/);
  assert.match(extensions, /新增资料表不属于开班前扩展范围/);
});

test("repair guide gives actionable fail-closed diagnosis for the three classroom incidents", async () => {
  const guide = await read("CODEX-REPAIR-GUIDE.md");

  assert.match(guide, /TASK_COST_LIMIT_EXCEEDED/);
  assert.match(guide, /US\$0\.25/);
  const luna = guide.indexOf("GPT-6 Luna");
  const split = guide.indexOf("拆成多项");
  assert.ok(luna >= 0 && split > luna, "GPT-6 Luna must be the first cost-limit remediation");
  assert.match(guide, /httpAttempted[^\n]*false/);
  assert.match(guide, /OTP_INVALID_EXPIRED_OR_USED/);
  assert.match(guide, /CLOUD_SESSION_CHALLENGE_REQUIRED/);
  assert.match(guide, /不自动重发/);
  assert.match(guide, /Railway部署后`502`/);
  assert.match(guide, /Service → Deployments → 失败Deployment → Deploy Logs \/ Build Logs/);
  assert.match(guide, /上一个SUCCESS → ⋯ → Rollback → Confirm/);
  assert.match(guide, /不会回滚`\/data` Volume中的数据库/);
  assert.match(guide, /\/healthz[^\n]*200/);
  assert.match(guide, /Restart[^\n]*不是Rollback/);
  assert.match(guide, /npm run check/);
});

test("student repair documents do not contain credential-shaped examples", async () => {
  const text = `${await read("AGENTS.md")}\n${await read("EXTENSIONS_RULES.md")}\n${await read("CODEX-REPAIR-GUIDE.md")}`;
  for (const forbidden of [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
    /\bsk-[A-Za-z0-9_-]{20,}\b/,
    /\b[A-Fa-f0-9]{64}\b/,
  ]) assert.doesNotMatch(text, forbidden);
});
