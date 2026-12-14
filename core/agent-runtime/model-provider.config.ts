import { z } from "zod";

const ModelProviderConfigSchema = z
  .object({
    providerKey: z.string().trim().min(1).max(100),
    modelKey: z.string().trim().min(1).max(200),
  })
  .strict();

export type ModelProviderConfig = z.infer<typeof ModelProviderConfigSchema>;

export function loadModelProviderConfig(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ModelProviderConfig {
  return ModelProviderConfigSchema.parse({
    providerKey: environment.AI_MODEL_PROVIDER,
    modelKey: environment.AI_MODEL_NAME,
  });
}
