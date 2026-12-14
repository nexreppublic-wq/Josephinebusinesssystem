import { z } from "zod";

import { UuidSchema } from "../../common/v1/common.schema.js";

export const SubtitleCueV1Schema = z.object({
  cueId: z.string().trim().min(1).max(160),
  rawAssetVersionId: UuidSchema,
  text: z.string().trim().min(1).max(2_000),
  sourceStartMs: z.number().int().nonnegative(),
  sourceEndMs: z.number().int().positive(),
  timelineStartMs: z.number().int().nonnegative(),
  timelineEndMs: z.number().int().positive(),
  confidence: z.number().min(0).max(1).nullable(),
}).strict().refine((value) => value.sourceEndMs > value.sourceStartMs, {
  message: "Subtitle source end must follow source start.",
}).refine((value) => value.timelineEndMs > value.timelineStartMs, {
  message: "Subtitle timeline end must follow timeline start.",
});

export const SubtitleTrackV1Schema = z.object({
  contractVersion: z.literal("1.0.0"),
  trackId: UuidSchema,
  editingJobId: UuidSchema,
  language: z.string().trim().min(2).max(40),
  source: z.literal("WHISPER_CPP"),
  whisperVersion: z.string().trim().min(1).max(40),
  model: z.string().trim().min(1).max(80),
  transcriptText: z.string().max(200_000),
  cues: z.array(SubtitleCueV1Schema).max(20_000),
  humanReviewRequired: z.literal(true),
}).strict();

export type SubtitleTrackV1 = z.infer<typeof SubtitleTrackV1Schema>;
