import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { companyLogoMarkup, bindCompanyLogoFallbacks } from "../../apps/dashboard/public/company-logo.js";

for (const kind of ["Horizontal", "Square", "Symbol", "Wordmark", "Transparent PNG"]) {
  test(`${kind} uses the same unmasked company artwork component`, () => {
    const html = companyLogoMarkup({ logo: "data:image/png;base64,test", companyName: "Student Company", initial: "SC" });
    assert.match(html, /class="company-logo__image"/);
    assert.match(html, /alt="Student Company"/);
    assert.doesNotMatch(html, /avatar|width="|height="|NexRep/);
  });
}
test("no uploaded logo and tablet compact mode render a usable initial, no broken image", () => {
  assert.doesNotMatch(companyLogoMarkup({ companyName: "Student Company", initial: "SC" }), /<img/);
  const compact = companyLogoMarkup({ logo: "data:image/png;base64,test", initial: "SC", compact: true });
  assert.match(compact, /company-logo--compact/);
  assert.match(compact, />SC<\/span>/);
  assert.doesNotMatch(compact, /<img/);
});
test("failed image hides broken artwork and restores the original initial and company text", () => {
  const initial = { hidden: true };
  let removed = "";
  const image = { hidden: false, complete: true, naturalWidth: 0,
    parentElement: { querySelector: () => initial, classList: { add: () => {} } },
    addEventListener: () => {}, closest: () => ({ classList: { remove: (value: string) => { removed = value; } } }) };
  bindCompanyLogoFallbacks({ querySelectorAll: () => [image] } as unknown as Parameters<typeof bindCompanyLogoFallbacks>[0]);
  assert.equal(image.hidden, true); assert.equal(initial.hidden, false); assert.equal(removed, "has-company-logo");
});
test("company logo CSS preserves ratio and transparency without changing sidebar width or profile avatar", async () => {
  const css = await readFile(new URL("../../apps/dashboard/public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.company-logo\{[^}]*width:170px[^}]*max-width:100%[^}]*height:56px/);
  assert.match(css, /\.company-logo__image\{[^}]*width:auto;height:auto[^}]*object-fit:contain[^}]*border-radius:0[^}]*background:transparent/);
  assert.match(css, /\.setting-company-logo \.company-logo__image\{max-height:64px/);
  const app = await readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8");
  assert.match(app, /#drawer-brand-mark/);
  assert.match(app, /compact:selector==="#mobile-brand-mark"/);
  const settings = await readFile(new URL("../../apps/dashboard/public/settings.js", import.meta.url), "utf8");
  assert.match(settings, /companyLogoMarkup\(\{logo:config.branding.logo,companyName:config.branding.companyName/);
  assert.match(settings, /href="#\/brain"/);
  const brain = await readFile(new URL("../../apps/dashboard/public/company-brain.js", import.meta.url), "utf8");
  assert.match(brain, /normalizeImage\(file, false\)/);
  assert.match(brain, /\/api\/business-identity\/visual/);
});
for (const companyName of ["学生公司", "Student Company"]) {
  test(`${companyName} branding is configuration-driven and safely escaped`, () => {
    const html = companyLogoMarkup({ logo: "data:image/png;base64,test", companyName });
    assert.ok(html.includes(`alt="${companyName}"`));
    assert.ok(companyLogoMarkup({ initial: "<img>" }).includes("&lt;img&gt;"));
  });
}
