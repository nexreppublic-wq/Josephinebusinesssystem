import type { ApplicationDatabase } from "../../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../active-company-brain-resolver.js";
import { verifyPortableCompanyBrainPackageDigest } from "../../../schemas/company-brain/portable/v1/canonical-json.js";
import {
  PortableCompanyBrainPackageV1Schema,
  type PortableCompanyBrainPackageV1,
  type PortableJsonValue,
} from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";

export type CompanyBrainBrandTheme = {
  status: "ACTIVE" | "DEFAULT";
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  primarySoft: string;
  secondarySoft: string;
  brandText: string;
  brandSurface: string;
  onPrimary: string;
  onSecondary: string;
  source: "ACTIVE_COMPANY_BRAIN" | "AI_BUSINESS_SYSTEM_DEFAULT";
  sourceRefs: string[];
  explicitColors: string[];
  activeBrainVersionId: string | null;
  activeBrainVersion: number | null;
  extractionRule: "EXPLICIT_HEX_ONLY_FROM_FROZEN_V1_VISUAL_FIELDS";
};

const DEFAULT_COLORS = ["#315D62", "#667C76", "#4B7780"] as const;
const VISUAL_SOURCE_FIELDS = new Map([
  ["brand", new Set(["visual_rules"])],
  ["emp_brand", new Set(["b_visual"])],
]);

function hex(value: string): string {
  return `#${value.slice(1).toUpperCase()}`;
}

function rgb(value: string): [number, number, number] {
  return [1, 3, 5].map((index) => Number.parseInt(value.slice(index, index + 2), 16)) as [number, number, number];
}

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(value: string): number {
  const [red, green, blue] = rgb(value).map(channel) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(left: string, right: string): number {
  const leftLuminance = luminance(left);
  const rightLuminance = luminance(right);
  const bright = Math.max(leftLuminance, rightLuminance);
  const dark = Math.min(leftLuminance, rightLuminance);
  return (bright + 0.05) / (dark + 0.05);
}

function readableText(background: string): string {
  return contrast(background, "#17201E") >= 4.5 ? "#17201E" : "#FFFFFF";
}

function mixWithWhite(value: string, whiteRatio: number): string {
  const [red, green, blue] = rgb(value);
  const mix = (part: number) => Math.round(part * (1 - whiteRatio) + 255 * whiteRatio)
    .toString(16).padStart(2, "0").toUpperCase();
  return `#${mix(red)}${mix(green)}${mix(blue)}`;
}

function isChromatic(value: string): boolean {
  const values = rgb(value);
  return Math.max(...values) - Math.min(...values) >= 24;
}

function stringLeaves(value: PortableJsonValue): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (value && typeof value === "object") return Object.values(value).flatMap(stringLeaves);
  return [];
}

export function resolveCompanyBrainBrandTheme(sourceSnapshot: unknown, binding: {
  activeBrainVersionId: string;
  activeBrainVersion: number;
}): CompanyBrainBrandTheme {
  const parsed = PortableCompanyBrainPackageV1Schema.safeParse(sourceSnapshot);
  if (!parsed.success || !verifyPortableCompanyBrainPackageDigest(sourceSnapshot as PortableCompanyBrainPackageV1)) {
    return defaultCompanyBrainBrandTheme();
  }

  const sourceRefs: string[] = [];
  const explicitColors: string[] = [];
  for (const module of parsed.data.modules) {
    const allowedQuestions = VISUAL_SOURCE_FIELDS.get(module.moduleId);
    if (!allowedQuestions) continue;
    for (const answer of module.answers) {
      if (!allowedQuestions.has(answer.questionId)) continue;
      const colors = stringLeaves(answer.structuredAnswer)
        .flatMap((value) => value.match(/#[0-9a-fA-F]{6}\b/g) ?? [])
        .map(hex);
      if (colors.length > 0) sourceRefs.push(`${module.moduleId}.${answer.questionId}`);
      for (const color of colors) if (!explicitColors.includes(color)) explicitColors.push(color);
    }
  }
  const palette = explicitColors.filter(isChromatic);
  if (palette.length === 0) return defaultCompanyBrainBrandTheme(binding);

  const primaryColor = palette[0]!;
  const secondaryColor = palette[1] ?? primaryColor;
  const accentColor = palette[2] ?? secondaryColor;
  return {
    status: "ACTIVE",
    primaryColor,
    secondaryColor,
    accentColor,
    primarySoft: mixWithWhite(primaryColor, 0.9),
    secondarySoft: mixWithWhite(secondaryColor, 0.9),
    brandText: "#17201E",
    brandSurface: mixWithWhite(primaryColor, 0.95),
    onPrimary: readableText(primaryColor),
    onSecondary: readableText(secondaryColor),
    source: "ACTIVE_COMPANY_BRAIN",
    sourceRefs,
    explicitColors,
    activeBrainVersionId: binding.activeBrainVersionId,
    activeBrainVersion: binding.activeBrainVersion,
    extractionRule: "EXPLICIT_HEX_ONLY_FROM_FROZEN_V1_VISUAL_FIELDS",
  };
}

export function defaultCompanyBrainBrandTheme(binding: {
  activeBrainVersionId: string;
  activeBrainVersion: number;
} | null = null): CompanyBrainBrandTheme {
  const [primaryColor, secondaryColor, accentColor] = DEFAULT_COLORS;
  return {
    status: "DEFAULT",
    primaryColor,
    secondaryColor,
    accentColor,
    primarySoft: mixWithWhite(primaryColor, 0.9),
    secondarySoft: mixWithWhite(secondaryColor, 0.9),
    brandText: "#173A3D",
    brandSurface: "#F4F7F6",
    onPrimary: readableText(primaryColor),
    onSecondary: readableText(secondaryColor),
    source: "AI_BUSINESS_SYSTEM_DEFAULT",
    sourceRefs: [],
    explicitColors: [],
    activeBrainVersionId: binding?.activeBrainVersionId ?? null,
    activeBrainVersion: binding?.activeBrainVersion ?? null,
    extractionRule: "EXPLICIT_HEX_ONLY_FROM_FROZEN_V1_VISUAL_FIELDS",
  };
}

export class CompanyBrainBrandThemeService {
  constructor(readonly database: ApplicationDatabase) {}

  async current(): Promise<CompanyBrainBrandTheme> {
    const active = await resolveAuthoritativeActiveCompanyBrain(this.database);
    if (!active?.sourceSnapshot) return defaultCompanyBrainBrandTheme(active ? {
      activeBrainVersionId: active.versionId,
      activeBrainVersion: active.versionNumber,
    } : null);
    return resolveCompanyBrainBrandTheme(active.sourceSnapshot, {
      activeBrainVersionId: active.versionId,
      activeBrainVersion: active.versionNumber,
    });
  }
}
