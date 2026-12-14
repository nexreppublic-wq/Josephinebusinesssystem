import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { ApplicationDatabase } from "../../database/database.js";
import { assertNoSecrets } from "../agent-runtime/secret-guard.js";
import {StudentPersonalizationSchema,EmptyStudentPersonalization} from '../working-preferences/student-personalization.schema.js';
import {officialDefaultTheme} from '../../apps/dashboard/public/theme-studio-library.js';

export const EmployeeKeys = ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"] as const;
export const CurrencySchema = z.string().regex(/^[A-Z]{3}$/).refine(value => {
  try { return Intl.supportedValuesOf("currency").includes(value); } catch { return false; }
}, "Use a supported ISO currency code.");
const PhotoSchema = z.string().max(600_000).refine(value => {
  if (value === "") return true;
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return false;
  const bytes = Buffer.from(match[2]!, "base64");
  return match[1] === "jpeg" ? bytes.subarray(0,3).equals(Buffer.from([255,216,255]))
    : match[1] === "png" ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WEBP";
}, "Use a normalized JPEG, PNG, or WebP photo.");
const Label = z.string().trim().min(1).max(120);
const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a six-digit hex color.");
export const ThemeStudioSchema=z.object({mode:z.enum(["inherit","custom"]),themeId:z.string().max(80).nullable(),brandBrief:z.string().max(1000),
  primaryColor:HexColorSchema,secondaryColor:HexColorSchema,backgroundColor:HexColorSchema,
  gradient:z.object({colors:z.array(HexColorSchema).min(2).max(3),angle:z.number().min(0).max(360)}).strict().nullable()}).strict();
export const DashboardFontFamilySchema = z.enum(["system-ui", "Arial, sans-serif", "Georgia, serif"]);
export const DeploymentVisualIdentityInputSchema = z.object({
  logo: PhotoSchema,
  primaryColor: HexColorSchema,
  secondaryColor: HexColorSchema,
  accentColor: HexColorSchema,
  fontFamily: DashboardFontFamilySchema,
  themeStudio: ThemeStudioSchema.optional(),
}).strict();
export const DeploymentVisualIdentityV1Schema = DeploymentVisualIdentityInputSchema.extend({
  source: z.literal("HUMAN_CONFIRMED_STUDENT_DEPLOYMENT"),
  confirmedAt: z.string().datetime(),
  confirmedBy: Label,
}).strict();
export type DeploymentVisualIdentityV1 = z.infer<typeof DeploymentVisualIdentityV1Schema>;
export const TimezoneSchema = z.string().max(100).refine(value => {
  if (value === "") return true; // Browser resolution, then explicit UTC fallback.
  if (!/^(?:UTC|GMT|[A-Za-z_]+\/[A-Za-z_+\-/0-9]+)$/.test(value)) return false;
  try { new Intl.DateTimeFormat("en", {timeZone:value}).format(0); return true; } catch { return false; }
}, "Use an IANA timezone.");
export const DeploymentConfigurationV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  profile: z.object({ displayName: Label, photo: PhotoSchema, timezone: TimezoneSchema.optional() }).strict(),
  branding: z.object({ companyName: Label, systemName: Label, logo: PhotoSchema }).strict(),
  language: z.object({ interface: z.enum(["zh","en"]), aiWorking: z.enum(["AUTO","zh","en"]) }).strict(),
  business: z.object({ currency: CurrencySchema }).strict(),
  usage: z.object({ currency: z.literal("USD"), monthlyBudgetTarget: z.number().positive().max(1_000_000) }).strict(),
  visualIdentity: DeploymentVisualIdentityV1Schema.nullable().default(null),
  // Persist only on first installation. Missing legacy values retain inheritance;
  // reading an old row or upgrading must never inject a new default into it.
  initialTheme: ThemeStudioSchema.nullable().default(null),
  studentPersonalization:StudentPersonalizationSchema.default(EmptyStudentPersonalization),
  employees: z.object({
    "marketing-manager": z.object({ avatar: PhotoSchema, displayName: z.string().trim().max(120) }).strict(),
    "brand-ambassador": z.object({ avatar: PhotoSchema, displayName: z.string().trim().max(120) }).strict(),
    "ads-specialist": z.object({ avatar: PhotoSchema, displayName: z.string().trim().max(120) }).strict(),
    "sales-consultant": z.object({ avatar: PhotoSchema, displayName: z.string().trim().max(120) }).strict(),
  }).strict(),
}).strict();
export type DeploymentConfigurationV1 = z.infer<typeof DeploymentConfigurationV1Schema>;
export const PortableConfigurationDefaults: DeploymentConfigurationV1 = {
  schemaVersion:"1.0.0", profile:{displayName:"Business Owner",photo:"",timezone:""},
  branding:{companyName:"Your Company",systemName:"AI Business System",logo:""},
  language:{interface:"zh",aiWorking:"AUTO"}, business:{currency:"MYR"},
  usage:{currency:"USD",monthlyBudgetTarget:20},
  visualIdentity:null,
  initialTheme:officialDefaultTheme(),
  studentPersonalization:EmptyStudentPersonalization,
  employees:Object.fromEntries(EmployeeKeys.map(key=>[key,{avatar:"",displayName:""}])) as DeploymentConfigurationV1["employees"],
};

export class DeploymentConfigurationService {
  constructor(readonly database: ApplicationDatabase) {}
  async get(): Promise<DeploymentConfigurationV1> {
    const row = await this.database.query<{ content: unknown }>("SELECT content FROM deployment_configuration WHERE singleton=true");
    return DeploymentConfigurationV1Schema.parse(row.rows[0]?.content ?? PortableConfigurationDefaults);
  }
  async save(input: unknown, expectedRevision: number) {
    const parsed = DeploymentConfigurationV1Schema.parse(input);
    // Visual identity has a dedicated Human-confirmation boundary. General Settings
    // writes may carry a stale copy, but can never create or replace its provenance.
    const current = await this.get();
    const content = { ...parsed, visualIdentity: current.visualIdentity,initialTheme:current.initialTheme,studentPersonalization:current.studentPersonalization };
    assertNoSecrets(content,"Deployment Configuration");
    const result = await this.database.query<{revision:number}>(`UPDATE deployment_configuration SET content=$1::jsonb,
      revision=revision+1, updated_at=CURRENT_TIMESTAMP WHERE singleton=true AND revision=$2 RETURNING revision`,
      [JSON.stringify(content), expectedRevision]);
    if (!result.rows[0]) throw new Error("Configuration changed. Reload Settings before saving.");
    return { content, revision:result.rows[0].revision };
  }
  async saveHumanConfirmedVisualIdentity(
    input: unknown,
    expectedRevision: number,
    confirmedBy: string,
    now: string = new Date().toISOString(),
  ) {
    const visual = DeploymentVisualIdentityInputSchema.parse(input);
    const reviewer = Label.parse(confirmedBy);
    const confirmedAt = z.string().datetime().parse(now);
    const current = await this.get();
    const content: DeploymentConfigurationV1 = {
      ...current,
      visualIdentity: {
        ...visual,
        source: "HUMAN_CONFIRMED_STUDENT_DEPLOYMENT",
        confirmedAt,
        confirmedBy: reviewer,
      },
    };
    assertNoSecrets(content,"Deployment Visual Identity");
    const result = await this.database.query<{revision:number}>(`UPDATE deployment_configuration SET content=$1::jsonb,
      revision=revision+1, updated_at=CURRENT_TIMESTAMP WHERE singleton=true AND revision=$2 RETURNING revision`,
      [JSON.stringify(content), expectedRevision]);
    if (!result.rows[0]) throw new Error("Configuration changed. Reload Company Brain before saving visual identity.");
    return { content, revision:result.rows[0].revision };
  }
  async snapshot() {
    const row = await this.database.query<{revision:number}>("SELECT revision FROM deployment_configuration WHERE singleton=true");
    return {content:await this.get(),revision:row.rows[0]?.revision??0};
  }
  async initializeCurrentDeployment() {
    const exists = await this.database.query("SELECT singleton FROM deployment_configuration WHERE singleton=true");
    const current = JSON.parse(await readFile(new URL("../../config/dashboard.config.json",import.meta.url),"utf8"));
    if (exists.rowCount) {
      // Add only a missing preference. Never overwrite an Owner's saved timezone.
      const timezone = TimezoneSchema.parse(current.profile?.timezone ?? "");
      await this.database.query(`UPDATE deployment_configuration SET content=jsonb_set(content,'{profile,timezone}',$1::jsonb),
        revision=revision+1, updated_at=CURRENT_TIMESTAMP WHERE singleton=true AND NOT (content->'profile' ? 'timezone')`,[JSON.stringify(timezone)]);
      return;
    }
    const content = DeploymentConfigurationV1Schema.parse({ ...PortableConfigurationDefaults,
      profile:{...PortableConfigurationDefaults.profile,...current.profile},
      branding:current.branding??PortableConfigurationDefaults.branding,
      usage:current.usage??PortableConfigurationDefaults.usage });
    assertNoSecrets(content,"Deployment Configuration");
    await this.database.query(`INSERT INTO deployment_configuration(singleton,content,revision) VALUES(true,$1::jsonb,1)
      ON CONFLICT(singleton) DO NOTHING`,[JSON.stringify(content)]);
  }
}

export function budgetState(cost: number, budget: number) {
  const percentage = budget > 0 ? cost/budget*100 : 0;
  return {percentage,status:percentage>=100?"EXCEEDED":percentage>=80?"WARNING":"NORMAL",hardLimit:false};
}
export function resolveAdsCurrency(business: string, meta: string | null = null) {
  CurrencySchema.parse(business); if(meta) CurrencySchema.parse(meta);
  return {currency:meta??business,source:meta?"META_ACCOUNT":"BUSINESS_SETTING",businessCurrency:business,
    mismatch:Boolean(meta&&meta!==business),converted:false};
}
