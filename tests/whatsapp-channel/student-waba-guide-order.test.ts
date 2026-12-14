import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Student item 2: while the channel is OFF (or needs re-setup) the webhook answers 409, so Meta's
// webhook verification can only pass after Receive Only is enabled. The guides used to say the opposite.
const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("student WABA guides enable Receive Only before Meta webhook verification, also after a domain change", async () => {
  const advisor = await read("docs/deployment/U22_AI_ADVISOR_GUIDE_20261030.md");
  const steps = advisor.slice(advisor.indexOf("### 连接步骤"), advisor.indexOf("Meta开发者测试号码只能证明"));
  assert.ok(steps.indexOf("启用Receive Only") > 0, "the connection steps enable Receive Only");
  assert.ok(steps.indexOf("启用Receive Only") < steps.indexOf("Callback URL"), "Receive Only comes before the Callback URL");
  const domain = advisor.slice(advisor.indexOf("## 以后更换自定义域名"));
  assert.ok(domain.indexOf("重新填写并保存") < domain.indexOf("Webhook Callback URL改为新域名"), "re-save before the new Callback URL");
  assert.ok(domain.indexOf("启用Receive Only") < domain.indexOf("Webhook Callback URL改为新域名"));
  assert.match(advisor, /Enable Receive Only before verifying the webhook in Meta/);

  const guide = await read("docs/deployment/STUDENT_SYSTEM_GUIDE.md");
  assert.doesNotMatch(guide, /换domain后先更新Meta webhook/);
  assert.match(guide, /先启用Receive Only，再到Meta验证Webhook/);

  const card = await read("docs/deployment/U22_STUDENT_CHANNEL_SETUP_CARD_20261030.md");
  const domainCard = card.slice(card.indexOf("## 换自定义域名时"), card.indexOf("## 安全提醒"));
  assert.ok(domainCard.indexOf("重新填写并保存") < domainCard.indexOf("Callback URL"));
  assert.match(card, /先只开 Receive Only[^\n]*然后\*\*才到 Meta 后台填 Callback URL/);
  assert.doesNotMatch(card, /update Meta's webhook and save both setups again/);
});

// Student item 6: the system never calls subscribed_apps, so every guide must tell the student to do it once.
test("student WABA guides include the one-time subscribed_apps step after webhook verification", async () => {
  for (const path of ["docs/deployment/U22_AI_ADVISOR_GUIDE_20261030.md", "docs/deployment/STUDENT_SYSTEM_GUIDE.md",
    "docs/deployment/U22_STUDENT_CHANNEL_SETUP_CARD_20261030.md"]) {
    const text = await read(path);
    assert.match(text, /POST \/<WABA-ID>\/subscribed_apps/, path);
    assert.match(text, /\{"success":true\}/, path);
  }
  const advisor = await read("docs/deployment/U22_AI_ADVISOR_GUIDE_20261030.md");
  const steps = advisor.slice(advisor.indexOf("### 连接步骤"), advisor.indexOf("Meta开发者测试号码只能证明"));
  assert.ok(steps.indexOf("Callback URL") < steps.indexOf("subscribed_apps"), "subscribe after the webhook is verified");
  assert.match(advisor, /- \[ \] [^\n]*subscribed_apps/);
});
