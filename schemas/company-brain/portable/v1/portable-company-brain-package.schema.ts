import { z } from "zod";

export const PORTABLE_COMPANY_BRAIN_CONTRACT_VERSION = "1.0.0" as const;

export type PortableJsonValue =
  | string
  | number
  | boolean
  | null
  | PortableJsonValue[]
  | { [key: string]: PortableJsonValue };

const PortableJsonValueSchema: z.ZodType<PortableJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(PortableJsonValueSchema),
    z.record(z.string(), PortableJsonValueSchema),
  ]),
);

const ConfirmedAnswerValueSchema = PortableJsonValueSchema.refine(
  (value) => value !== null && !(typeof value === "string" && value.trim().length === 0),
  "A Human-confirmed answer must not be null or an empty string.",
);

export const PortableCompanyBrainAnswerV1Schema = z
  .object({
    questionId: z.string().regex(/^[a-z][a-z0-9_]*$/).max(100),
    question: z.string().trim().min(1).max(1_000),
    tier: z.enum(["core", "recommended", "advanced"]),
    required: z.boolean(),
    knowledgeType: z.enum(["long_term", "operating"]),
    originalLanguage: z.string().trim().min(2).max(35),
    originalAnswer: ConfirmedAnswerValueSchema,
    structuredAnswer: ConfirmedAnswerValueSchema,
    verification: z.literal("HUMAN_ANSWER"),
  })
  .strict();

export const PortableCompanyBrainModuleV1Schema = z
  .object({
    code: z.string().trim().min(1).max(30),
    moduleId: z.string().regex(/^[a-z][a-z0-9_]*$/).max(100),
    title: z.string().trim().min(1).max(200),
    employeeRelevance: z.enum(["common", "marketing", "brand", "ads", "sales"]),
    enabled: z.boolean(),
    answers: z.array(PortableCompanyBrainAnswerV1Schema).min(1).max(512),
  })
  .strict();

const EmployeeFlagsSchema = z
  .object({ marketing: z.boolean(), brand: z.boolean(), ads: z.boolean(), sales: z.boolean() })
  .strict();

const EmployeeReadinessSchema = z
  .object({
    marketing: z.enum(["READY", "NOT_READY", "NOT_APPLICABLE"]),
    brand: z.enum(["READY", "NOT_READY", "NOT_APPLICABLE"]),
    ads: z.enum(["READY", "NOT_READY", "NOT_APPLICABLE"]),
    sales: z.enum(["READY", "NOT_READY", "NOT_APPLICABLE"]),
  })
  .strict();

export const PortableCompanyBrainPackageV1Schema = z
  .object({
    contractVersion: z.literal(PORTABLE_COMPANY_BRAIN_CONTRACT_VERSION),
    producerSchemaVersion: z.string().trim().min(1).max(50),
    brainRevision: z.string().trim().min(1).max(100),
    companyId: z.uuid(),
    packageId: z.uuid(),
    language: z.string().trim().min(2).max(35),
    subjectType: z.literal("business"),
    status: z.literal("HUMAN_CONFIRMED"),
    confirmedAt: z.iso.datetime({ offset: true }),
    enabledEmployees: EmployeeFlagsSchema,
    modules: z.array(PortableCompanyBrainModuleV1Schema).min(1).max(64),
    permissions: z
      .object({
        askHuman: z.string().trim().min(1).max(50_000),
        humanApproval: z.string().trim().min(1).max(50_000),
        privateInformation: z.string().trim().min(1).max(50_000),
      })
      .strict()
      .optional(),
    employeeReadiness: EmployeeReadinessSchema.optional(),
    verification: z
      .object({
        humanConfirmed: z.literal(true),
        coreCompletion: z.literal(100),
        confirmedBy: z.string().trim().min(1).max(200),
      })
      .strict(),
    secretsIncluded: z.literal(false),
    integrity: z
      .object({
        algorithm: z.literal("SHA-256"),
        canonicalization: z.literal("RFC8785-JCS"),
        digestCoverage: z.literal("TOP_LEVEL_EXCLUDING_INTEGRITY"),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, context) => {
    const moduleIds = new Set<string>();
    const moduleCodes = new Set<string>();
    const answerKeys = new Set<string>();

    value.modules.forEach((module, moduleIndex) => {
      if (moduleIds.has(module.moduleId)) {
        context.addIssue({ code: "custom", path: ["modules", moduleIndex, "moduleId"], message: "Duplicate moduleId." });
      }
      if (moduleCodes.has(module.code)) {
        context.addIssue({ code: "custom", path: ["modules", moduleIndex, "code"], message: "Duplicate module code." });
      }
      moduleIds.add(module.moduleId);
      moduleCodes.add(module.code);

      module.answers.forEach((answer, answerIndex) => {
        const key = `${module.moduleId}:${answer.questionId}`;
        if (answerKeys.has(key)) {
          context.addIssue({
            code: "custom",
            path: ["modules", moduleIndex, "answers", answerIndex, "questionId"],
            message: "Duplicate moduleId + questionId mapping key.",
          });
        }
        answerKeys.add(key);
      });
    });
  });

export type PortableCompanyBrainPackageV1 = z.infer<typeof PortableCompanyBrainPackageV1Schema>;

