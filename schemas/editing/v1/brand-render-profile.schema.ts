import { z } from "zod";

import { PortableRelativePathSchema, UuidSchema } from "../../common/v1/common.schema.js";

const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/).transform((value) => value.toUpperCase());

export const BrandLogoReferenceV1Schema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("NONE"), value: z.null() }).strict(),
  z.object({
    kind: z.literal("DATA_URI"),
    value: z.string().regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/).max(600_000),
  }).strict(),
  z.object({
    kind: z.literal("ASSET_REFERENCE"),
    assetVersionId: UuidSchema,
    storageAdapter: z.string().trim().min(1).max(100),
    objectKey: PortableRelativePathSchema,
  }).strict(),
]);

export const BrandRenderProfileV1Schema = z.object({
  contractVersion: z.literal("1.0.0"),
  companyName: z.string().trim().min(1).max(120),
  logo: BrandLogoReferenceV1Schema,
  colors: z.object({
    primary: HexColorSchema,
    secondary: HexColorSchema,
    accent: HexColorSchema,
    text: HexColorSchema,
    subtitleBackground: HexColorSchema,
  }).strict(),
  subtitleStyle: z.object({
    fontFamily: z.enum(["Arial", "Segoe UI", "Helvetica", "sans-serif"]),
    fontSizePx: z.number().int().min(24).max(80),
    fontWeight: z.number().int().min(400).max(900),
    textColor: HexColorSchema,
    activeTextColor: HexColorSchema,
    backgroundColor: HexColorSchema,
    backgroundOpacity: z.number().min(0).max(1),
    bottomOffsetPx: z.number().int().min(80).max(600),
  }).strict(),
  logoPlacement: z.enum(["TOP_LEFT", "TOP_RIGHT", "BOTTOM_LEFT", "BOTTOM_RIGHT", "NONE"]),
  safeZone: z.object({
    topPx: z.number().int().min(0).max(400),
    rightPx: z.number().int().min(0).max(400),
    bottomPx: z.number().int().min(0).max(600),
    leftPx: z.number().int().min(0).max(400),
  }).strict(),
  ctaStyle: z.object({
    backgroundColor: HexColorSchema,
    textColor: HexColorSchema,
    accentColor: HexColorSchema,
    borderRadiusPx: z.number().int().min(0).max(80),
  }).strict(),
  sources: z.object({
    companyBrainProjectionDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    deploymentConfigurationRevision: z.number().int().nonnegative().nullable(),
    creativePackageId: UuidSchema,
  }).strict(),
}).strict();

export type BrandRenderProfileV1 = z.infer<typeof BrandRenderProfileV1Schema>;
