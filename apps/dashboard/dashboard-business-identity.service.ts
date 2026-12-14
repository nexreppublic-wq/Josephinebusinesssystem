import { z } from "zod";

import type { ApplicationDatabase } from "../../database/database.js";
import { CompanyBrainContentV1Schema } from "../../schemas/company-brain/v1/company-brain-version.schema.js";
import { DeploymentConfigurationService, DashboardFontFamilySchema,ThemeStudioSchema } from "../../core/deployment-config/configuration.js";
import {themePresentation} from "./public/theme-studio-library.js";
import { CompanyBrainBrandThemeService } from "../../core/company-brain/theme/company-brain-brand-theme.service.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";

const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const DashboardBusinessIdentityV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  companyName: z.string().trim().min(1),
  systemName: z.string().trim().min(1),
  logo: z.string(),
  primaryColor: HexColorSchema,
  secondaryColor: HexColorSchema,
  accentColor: HexColorSchema,
  primarySoft: HexColorSchema,
  secondarySoft: HexColorSchema,
  onPrimary: HexColorSchema,
  onSecondary: HexColorSchema,
  fontFamily: DashboardFontFamilySchema,
  brandText: HexColorSchema,
  brandSurface: HexColorSchema,
  activeBrainVersion: z.number().int().positive().nullable(),
  activeBrainVersionId: z.string().uuid().nullable(),
  activeBrainDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  activationId: z.string().uuid().nullable(),
  brandThemeStatus: z.enum(["ACTIVE", "DEFAULT","CUSTOM"]),
  themeStudio:ThemeStudioSchema.nullable(),
  inheritedTheme:z.object({primaryColor:HexColorSchema,secondaryColor:HexColorSchema,backgroundColor:HexColorSchema}).strict(),
  visualIdentitySource: z.enum(["ACTIVE_COMPANY_BRAIN", "AI_BUSINESS_SYSTEM_DEFAULT","HUMAN_CONFIRMED_STUDENT_DEPLOYMENT"]),
  brandFieldMapping: z.object({
    sourceRefs: z.array(z.string()),
    explicitColors: z.array(HexColorSchema),
    extractionRule: z.literal("EXPLICIT_HEX_ONLY_FROM_FROZEN_V1_VISUAL_FIELDS"),
  }).strict(),
  provenance: z.object({
    companyName: z.enum(["STRUCTURED_ACTIVE_COMPANY_BRAIN", "NEUTRAL_FALLBACK"]),
    systemName: z.enum(["STUDENT_DEPLOYMENT", "NEUTRAL_FALLBACK"]),
    visualIdentity: z.enum(["ACTIVE_COMPANY_BRAIN", "AI_BUSINESS_SYSTEM_DEFAULT","HUMAN_CONFIRMED_STUDENT_DEPLOYMENT"]),
    packageId: z.string().uuid().nullable(),
    packageDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    reviewer: z.string().nullable(),
    reviewedAt: z.string().nullable(),
    activatedBy: z.string().nullable(),
    activatedAt: z.string().nullable(),
    previousActiveVersionId: z.string().uuid().nullable(),
    visualIdentityConfirmedBy: z.string().nullable(),
    visualIdentityConfirmedAt: z.string().nullable(),
  }).strict(),
  generatedAt: z.string().datetime(),
}).strict();

export type DashboardBusinessIdentityV1 = z.infer<typeof DashboardBusinessIdentityV1Schema>;

function iso(value: string | Date | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function neutralSystemName(candidate: string): { value: string; source: "STUDENT_DEPLOYMENT" | "NEUTRAL_FALLBACK" } {
  const value = candidate.trim();
  return value && !/nexrep/i.test(value)
    ? { value, source: "STUDENT_DEPLOYMENT" }
    : { value: "AI Business System", source: "NEUTRAL_FALLBACK" };
}

export class DashboardBusinessIdentityService {
  constructor(
    readonly database: ApplicationDatabase,
    readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async get(): Promise<DashboardBusinessIdentityV1> {
    const [configuration, active, theme] = await Promise.all([
      new DeploymentConfigurationService(this.database).get(),
      resolveAuthoritativeActiveCompanyBrain(this.database),
      new CompanyBrainBrandThemeService(this.database).current(),
    ]);
    const activeContent = active ? CompanyBrainContentV1Schema.parse(active.content) : null;
    const studentTheme=configuration.visualIdentity?.themeStudio;
    const themeStudio=studentTheme??configuration.initialTheme;
    const manual=themeStudio?.mode==="custom"?themePresentation(themeStudio):null;
    const officialDefault=Boolean(manual&&!studentTheme);
    const visualIdentitySource = officialDefault?"AI_BUSINESS_SYSTEM_DEFAULT":manual?"HUMAN_CONFIRMED_STUDENT_DEPLOYMENT":theme.source;
    const systemName = neutralSystemName(configuration.branding.systemName);

    return DashboardBusinessIdentityV1Schema.parse({
      schemaVersion: "1.0.0",
      companyName: activeContent?.identity.name ?? "Your Company",
      systemName: systemName.value,
      logo: configuration.visualIdentity?.logo ?? configuration.branding.logo,
      primaryColor: manual?.primary??theme.primaryColor,
      secondaryColor: manual?.secondary??theme.secondaryColor,
      accentColor: manual?.secondary??theme.accentColor,
      primarySoft: manual?.surface??theme.primarySoft,
      secondarySoft: manual?.surface??theme.secondarySoft,
      onPrimary: manual?.primaryText??theme.onPrimary,
      onSecondary: manual?.secondaryText??theme.onSecondary,
      fontFamily: configuration.visualIdentity?.fontFamily ?? "system-ui",
      brandText: manual?.foreground??theme.brandText,
      brandSurface: manual?.surface??theme.brandSurface,
      activeBrainVersion: active?.versionNumber ?? null,
      activeBrainVersionId: active?.versionId ?? null,
      activeBrainDigest: active ? active.brainDigest ?? active.checksumSha256 : null,
      activationId: active?.activationId ?? null,
      brandThemeStatus: officialDefault?"DEFAULT":manual?"CUSTOM":theme.status,
      themeStudio,
      inheritedTheme:{primaryColor:theme.primaryColor,secondaryColor:theme.secondaryColor,backgroundColor:"#F4F7F6"},
      visualIdentitySource,
      brandFieldMapping: {
        sourceRefs: theme.sourceRefs,
        explicitColors: theme.explicitColors,
        extractionRule: theme.extractionRule,
      },
      provenance: {
        companyName: active ? "STRUCTURED_ACTIVE_COMPANY_BRAIN" : "NEUTRAL_FALLBACK",
        systemName: systemName.source,
        visualIdentity: visualIdentitySource,
        packageId: active?.packageId ?? null,
        packageDigest: active?.packageDigest ?? null,
        reviewer: active?.reviewer ?? null,
        reviewedAt: iso(active?.reviewedAt ?? null),
        activatedBy: active?.activatedBy ?? null,
        activatedAt: iso(active?.activationRecordedAt ?? active?.activatedAt ?? null),
        previousActiveVersionId: active?.previousActiveVersionId ?? null,
        visualIdentityConfirmedBy: configuration.visualIdentity?.confirmedBy ?? null,
        visualIdentityConfirmedAt: configuration.visualIdentity?.confirmedAt ?? null,
      },
      generatedAt: this.now(),
    });
  }
}
