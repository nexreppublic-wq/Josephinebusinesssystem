import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { greetingTime, resolveGreetingTimezone } from "../../apps/dashboard/public/greeting-time.js";
import { DeploymentConfigurationService, PortableConfigurationDefaults, TimezoneSchema } from "../../core/deployment-config/configuration.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const labels = Object.fromEntries(await Promise.all(["zh", "en"].map(async lang => [lang,
  JSON.parse(await readFile(new URL(`../../apps/dashboard/public/locales/${lang}.json`, import.meta.url), "utf8"))])));
const boundaries = [["00:00","lateNight"],["04:59","lateNight"],["05:00","morning"],["11:59","morning"],
  ["12:00","afternoon"],["17:59","afternoon"],["18:00","evening"],["23:59","evening"]];
const expected = { zh: { lateNight:"夜深了",morning:"早上好",afternoon:"下午好",evening:"晚上好" },
  en: {lateNight:"Working late?",morning:"Good morning",afternoon:"Good afternoon",evening:"Good evening"} };
for (const [time, period] of boundaries) {
  for (const lang of ["zh", "en"] as const) {
    test(`${lang} deterministic Kuala Lumpur ${time} -> ${period}`, () => {
      const result = greetingTime(new Date(`2026-09-17T${time}:00+08:00`), "Asia/Kuala_Lumpur", "America/New_York");
      assert.equal(result.key, `header.${period}`);
      const label = labels[lang][result.key].replace("{name}", "Student Owner");
      assert.ok(label.startsWith(expected[lang][period as keyof typeof expected.zh]));
      assert.ok(label.includes("Student Owner"));
    });
  }
}
test("configured timezone wins over browser; different zones resolve the same instant differently", () => {
  const now = new Date("2026-09-16T16:31:00Z");
  assert.equal(greetingTime(now,"Asia/Kuala_Lumpur","America/New_York").key,"header.lateNight");
  assert.equal(greetingTime(now,"America/New_York","Asia/Kuala_Lumpur").key,"header.afternoon");
});
test("unset/invalid deployment timezone uses browser IANA zone, then explicit safe UTC", () => {
  assert.equal(resolveGreetingTimezone("","Asia/Tokyo"),"Asia/Tokyo");
  assert.equal(resolveGreetingTimezone("Invalid/Zone","Europe/London"),"Europe/London");
  assert.equal(resolveGreetingTimezone("","Invalid/Zone"),"UTC");
  assert.equal(greetingTime(new Date("2026-09-16T16:31:00Z"),"","Asia/Tokyo").key,"header.lateNight");
  assert.throws(()=>TimezoneSchema.parse("+08:00"));
  assert.throws(()=>TimezoneSchema.parse("Invalid/Zone"));
  assert.equal(PortableConfigurationDefaults.profile.timezone,"");
});
test("timezone addition preserves legacy deployment preferences and an Owner-selected timezone", async () => {
  const db=await createTestDatabase();try {
    const dashboard=JSON.parse(await readFile(new URL("../../config/dashboard.config.json",import.meta.url),"utf8")) as {profile?:{timezone?:string}};
    const deploymentDefaultTimezone=TimezoneSchema.parse(dashboard.profile?.timezone??"");
    const service=new DeploymentConfigurationService(db);await service.initializeCurrentDeployment();
    const before=await service.snapshot();
    await db.query("UPDATE deployment_configuration SET content=content #- '{profile,timezone}'");
    await service.initializeCurrentDeployment();
    const added=await service.snapshot();assert.equal(added.content.profile.timezone,deploymentDefaultTimezone);
    assert.equal(added.content.profile.displayName,before.content.profile.displayName);
    assert.deepEqual(added.content.branding,before.content.branding);
    added.content.profile.timezone="Europe/London";await service.save(added.content,added.revision);
    await service.initializeCurrentDeployment();assert.equal((await service.get()).profile.timezone,"Europe/London");
  } finally {await db.close();}
});
test("all responsive Home presentations share the configured clock and bilingual Settings preference", async () => {
  const app=await readFile(new URL("../../apps/dashboard/public/app.js",import.meta.url),"utf8");
  assert.match(app,/greetingTime\(new Date\(\), config.profile.timezone\)/);
  assert.doesNotMatch(app,/new Date\(\)\.getHours\(\)/);
  const settings=await readFile(new URL("../../apps/dashboard/public/settings.js",import.meta.url),"utf8");
  assert.match(settings,/select\("profile.timezone","settings9.timezone"/);
  assert.equal(labels.zh["settings9.timezone"],"时区");assert.equal(labels.en["settings9.timezone"],"Timezone");
});
