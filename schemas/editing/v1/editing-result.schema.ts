import { z } from "zod";

import { PortableRelativePathSchema, UuidSchema } from "../../common/v1/common.schema.js";
import { SubtitleTrackV1Schema } from "./subtitle-track.schema.js";

export const EditingResultV1Schema = z.object({
  contractVersion: z.literal("1.0.0"),
  editingJobId: UuidSchema,
  editingPackageId: UuidSchema,
  creativePackageId: UuidSchema,
  finalAsset: z.object({
    assetId: UuidSchema,
    assetVersionId: UuidSchema,
    version: z.number().int().positive(),
    storageReference: z.object({
      adapter: z.string().trim().min(1).max(100),
      objectKey: PortableRelativePathSchema,
    }).strict(),
  }).strict(),
  checksumSha256: z.string().regex(/^[a-f0-9]{64}$/),
  byteSize: z.number().int().positive(),
  media: z.object({
    durationSeconds: z.number().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().positive(),
    codec: z.literal("h264"),
    pixelFormat: z.literal("yuv420p"),
    audioCodec: z.literal("aac"),
    audioChannels: z.number().int().positive(),
    audioSampleRate: z.number().int().positive(),
  }).strict(),
  subtitleTrack: SubtitleTrackV1Schema.nullable(),
  evidence: z.object({
    render: z.object({ status: z.literal("PASS"), rawRender: PortableRelativePathSchema }).strict(),
    probe: z.object({ status: z.literal("PASS") }).passthrough(),
    fullVideoDecode: z.literal("PASS"),
    fullAudioDecode: z.literal("PASS"),
    qaStatus: z.literal("TECHNICAL_PASS_HUMAN_REVIEW_REQUIRED"),
  }).strict(),
  humanProductionReview: z.object({
    status: z.literal("PENDING"),
    approvalId: UuidSchema,
  }).strict(),
}).strict();

export type EditingResultV1 = z.infer<typeof EditingResultV1Schema>;
