import { z } from "zod";

const ProductionUrlSchema = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
});

export const WhatsAppChannelConfigurationSchema = z.object({
  metaAppId: z.string().regex(/^[0-9]+$/),
  metaAppSecret: z.string().min(16),
  businessAccountId: z.string().regex(/^[0-9]+$/),
  wabaId: z.string().regex(/^[0-9]+$/),
  phoneNumberId: z.string().regex(/^[0-9]+$/),
  accessToken: z.string().min(16),
  webhookVerifyToken: z.string().min(16),
  webhookPublicUrl: ProductionUrlSchema,
  graphApiVersion: z.string().regex(/^v[0-9]+\.[0-9]+$/),
}).strict();

export type WhatsAppChannelConfiguration = z.infer<typeof WhatsAppChannelConfigurationSchema>;

const environmentMapping = {
  META_APP_ID: "metaAppId",
  META_APP_SECRET: "metaAppSecret",
  META_BUSINESS_ID: "businessAccountId",
  WHATSAPP_BUSINESS_ACCOUNT_ID: "wabaId",
  WHATSAPP_PHONE_NUMBER_ID: "phoneNumberId",
  WHATSAPP_ACCESS_TOKEN: "accessToken",
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: "webhookVerifyToken",
  WHATSAPP_WEBHOOK_PUBLIC_URL: "webhookPublicUrl",
  WHATSAPP_GRAPH_API_VERSION: "graphApiVersion",
} as const;

export function loadWhatsAppChannelConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): { config: WhatsAppChannelConfiguration | null; missing: string[]; valid: boolean } {
  const missing = Object.keys(environmentMapping).filter((name) => !environment[name]?.trim());
  const candidate = Object.fromEntries(
    Object.entries(environmentMapping).map(([environmentName, field]) => [field, environment[environmentName]?.trim()]),
  );
  const result = WhatsAppChannelConfigurationSchema.safeParse(candidate);
  return { config: result.success ? result.data : null, missing, valid: result.success };
}

export function whatsappSensitiveValues(config: WhatsAppChannelConfiguration): readonly string[] {
  return [config.metaAppSecret, config.accessToken, config.webhookVerifyToken];
}
