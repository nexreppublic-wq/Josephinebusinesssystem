import { z } from "zod";

export const SCHEMA_VERSION_V1 = "1.0.0" as const;

export const SchemaVersionV1Schema = z.literal(SCHEMA_VERSION_V1);
export const UuidSchema = z.uuid();
export const TimestampSchema = z.iso.datetime({ offset: true });
export const SlugSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const IdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const SemverSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/);

export const PortableRelativePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((value) => !value.startsWith("/") && !value.startsWith("\\"), {
    message: "Path must be relative.",
  })
  .refine((value) => !/^[A-Za-z]:[\\/]/.test(value), {
    message: "Machine-specific drive paths are not allowed.",
  })
  .refine(
    (value) =>
      !value
        .replaceAll("\\", "/")
        .split("/")
        .some((segment) => segment === ".."),
    { message: "Parent-directory traversal is not allowed." },
  );

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);

export const JsonObjectSchema = z.record(z.string(), JsonValueSchema);

export const VersionedEntityFields = {
  schemaVersion: SchemaVersionV1Schema,
  id: UuidSchema,
} as const;

export const AuditTimestampFields = {
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
} as const;

export const ActorTypeSchema = z.enum(["HUMAN", "AGENT", "SYSTEM"]);
export const ActorV1Schema = z
  .object({
    type: ActorTypeSchema,
    id: IdentifierSchema.optional(),
  })
  .strict();

export type ActorV1 = z.infer<typeof ActorV1Schema>;

