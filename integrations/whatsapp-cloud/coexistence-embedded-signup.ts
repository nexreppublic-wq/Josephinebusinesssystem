import { z } from "zod";

import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";

export const WHATSAPP_BUSINESS_APP_ONBOARDING_FEATURE = "whatsapp_business_app_onboarding" as const;
export const WHATSAPP_BUSINESS_APP_ONBOARDING_FINISH = "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" as const;
export const WHATSAPP_EMBEDDED_SIGNUP_MESSAGE_TYPE = "WA_EMBEDDED_SIGNUP" as const;

const IdSchema = z.string().regex(/^[0-9]+$/);
const SafeCodeSchema = z.string().min(8).max(4096).regex(/^[A-Za-z0-9._~-]+$/);
const TrustedOrigins = new Set(["https://www.facebook.com", "https://web.facebook.com"]);

const SessionMessageSchema = z.object({
  type: z.literal(WHATSAPP_EMBEDDED_SIGNUP_MESSAGE_TYPE),
  event: z.string().min(1).max(100),
  data: z.object({
    waba_id: IdSchema.optional(),
    phone_number_id: IdSchema.optional(),
    business_id: IdSchema.optional(),
    current_step: z.string().min(1).max(100).optional(),
    error_message: z.string().min(1).max(500).optional(),
  }).passthrough().optional(),
}).passthrough();

export type CoexistenceSessionOutcome =
  | { state: "FINISHED"; wabaId: string; phoneNumberId: string | null; businessId: string | null }
  | { state: "CANCELLED"; currentStep: string | null }
  | { state: "ERROR"; errorCode: "EMBEDDED_SIGNUP_ERROR" };

export interface CoexistenceProviderPort {
  exchangeAuthorizationCode(input: { code: string }): Promise<{
    outcome: "DEFINITIVE_SUCCESS" | "DEFINITIVE_REJECTION" | "UNCERTAIN";
    accessToken?: string;
    grantedScopes?: string[];
  }>;
  inspectWaba(input: { wabaId: string; accessToken: string }): Promise<{
    outcome: "DEFINITIVE_SUCCESS" | "DEFINITIVE_REJECTION" | "UNCERTAIN";
    wabaId?: string;
    businessId?: string;
  }>;
  discoverPhoneNumbers(input: { wabaId: string; accessToken: string }): Promise<{
    outcome: "DEFINITIVE_SUCCESS" | "DEFINITIVE_REJECTION" | "UNCERTAIN";
    phoneNumbers?: Array<{ id: string; displayPhoneNumber: string; coexistenceState?: string }>;
  }>;
}

export interface WhatsAppCredentialStorePort {
  store(input: {
    companyId: string;
    businessId: string;
    wabaId: string;
    phoneNumberId: string;
    accessToken: string;
  }): Promise<{ stored: true }>;
}

export class CoexistenceOnboardingError extends Error {
  constructor(readonly code: string) {
    super("WhatsApp Business App coexistence onboarding could not be completed.");
    this.name = "CoexistenceOnboardingError";
  }
}

function fail(code: string): never {
  throw new CoexistenceOnboardingError(code);
}

function parseData(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

function canonicalPhone(value: string): string {
  return value.replace(/[^0-9]/g, "");
}

export function isTrustedMetaEmbeddedSignupOrigin(origin: string): boolean {
  try { return TrustedOrigins.has(new URL(origin).origin); } catch { return false; }
}

export function buildCoexistenceLoginOptions(configId: string): Record<string, unknown> {
  if (!/^[0-9]+$/.test(configId)) fail("INVALID_EMBEDDED_SIGNUP_CONFIG_ID");
  return {
    config_id: configId,
    response_type: "code",
    override_default_response_type: true,
    extras: {
      setup: {},
      featureType: WHATSAPP_BUSINESS_APP_ONBOARDING_FEATURE,
      sessionInfoVersion: "3",
    },
  };
}

export function parseCoexistenceSessionMessage(origin: string, data: unknown): CoexistenceSessionOutcome {
  if (!isTrustedMetaEmbeddedSignupOrigin(origin)) fail("UNTRUSTED_EMBEDDED_SIGNUP_ORIGIN");
  const parsed = SessionMessageSchema.safeParse(parseData(data));
  if (!parsed.success) fail("INVALID_EMBEDDED_SIGNUP_MESSAGE");
  const event = parsed.data.event;
  const session = parsed.data.data ?? {};
  if (event === WHATSAPP_BUSINESS_APP_ONBOARDING_FINISH) {
    if (!session.waba_id) fail("WABA_ID_REQUIRED");
    return {
      state: "FINISHED",
      wabaId: session.waba_id,
      phoneNumberId: session.phone_number_id ?? null,
      businessId: session.business_id ?? null,
    };
  }
  if (event === "FINISH") fail("COEXISTENCE_COMPLETION_EVENT_REQUIRED");
  if (event === "CANCEL") return { state: "CANCELLED", currentStep: session.current_step ?? null };
  if (event === "ERROR") return { state: "ERROR", errorCode: "EMBEDDED_SIGNUP_ERROR" };
  fail("UNKNOWN_EMBEDDED_SIGNUP_RESULT");
}

export function captureTransientAuthorizationCode(response: unknown): string {
  const parsed = z.object({ authResponse: z.object({ code: z.string() }).nullable().optional() }).passthrough().safeParse(response);
  if (!parsed.success || !parsed.data.authResponse?.code) fail("AUTHORIZATION_CODE_NOT_RETURNED");
  const code = SafeCodeSchema.safeParse(parsed.data.authResponse.code);
  if (!code.success) fail("AUTHORIZATION_CODE_INVALID");
  return code.data;
}

export interface CompleteCoexistenceOnboardingInput {
  companyId: string;
  expectedBusinessId: string;
  approvedTargetPhoneAliases: string[];
  prohibitedWabaIds: string[];
  authorizationCode: string;
  session: Extract<CoexistenceSessionOutcome, { state: "FINISHED" }>;
}

export interface CoexistenceOnboardingEvidence {
  schemaVersion: "1.0.0";
  mode: "WHATSAPP_BUSINESS_APP_COEXISTENCE";
  completionEvent: typeof WHATSAPP_BUSINESS_APP_ONBOARDING_FINISH;
  companyId: string;
  businessId: string;
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  grantedScopes: string[];
  credentialStored: true;
  registrationMutationPerformed: false;
  productionWebhookMutationPerformed: false;
  messageSent: false;
}

export class WhatsAppCoexistenceOnboardingService {
  constructor(
    private readonly provider: CoexistenceProviderPort,
    private readonly credentials: WhatsAppCredentialStorePort,
  ) {}

  async complete(input: CompleteCoexistenceOnboardingInput): Promise<CoexistenceOnboardingEvidence> {
    if (!input.companyId.trim() || !IdSchema.safeParse(input.expectedBusinessId).success
      || !input.approvedTargetPhoneAliases.length || !SafeCodeSchema.safeParse(input.authorizationCode).success) {
      fail("ONBOARDING_BINDING_INCOMPLETE");
    }
    if (input.prohibitedWabaIds.includes(input.session.wabaId)) fail("PROHIBITED_LEGACY_WABA_BINDING");

    const exchange = await this.provider.exchangeAuthorizationCode({ code: input.authorizationCode });
    if (exchange.outcome === "UNCERTAIN") fail("UNKNOWN_RESULT_NO_RETRY");
    if (exchange.outcome !== "DEFINITIVE_SUCCESS" || !exchange.accessToken) fail("AUTHORIZATION_CODE_EXCHANGE_REJECTED");
    const token = exchange.accessToken;
    const scopes = [...new Set(exchange.grantedScopes ?? [])].sort();
    for (const required of ["whatsapp_business_management", "whatsapp_business_messaging"]) {
      if (!scopes.includes(required)) fail("REQUIRED_WHATSAPP_SCOPE_MISSING");
    }

    const waba = await this.provider.inspectWaba({ wabaId: input.session.wabaId, accessToken: token });
    if (waba.outcome === "UNCERTAIN") fail("UNKNOWN_RESULT_NO_RETRY");
    if (waba.outcome !== "DEFINITIVE_SUCCESS" || waba.wabaId !== input.session.wabaId || !waba.businessId) {
      fail("WABA_DISCOVERY_OR_BINDING_FAILED");
    }
    if (waba.businessId !== input.expectedBusinessId
      || (input.session.businessId !== null && input.session.businessId !== input.expectedBusinessId)) {
      fail("BUSINESS_BINDING_MISMATCH");
    }

    const discovered = await this.provider.discoverPhoneNumbers({ wabaId: input.session.wabaId, accessToken: token });
    if (discovered.outcome === "UNCERTAIN") fail("UNKNOWN_RESULT_NO_RETRY");
    if (discovered.outcome !== "DEFINITIVE_SUCCESS") fail("PHONE_DISCOVERY_REJECTED");
    const aliases = new Set(input.approvedTargetPhoneAliases.map(canonicalPhone).filter(Boolean));
    const matches = (discovered.phoneNumbers ?? []).filter((phone) => aliases.has(canonicalPhone(phone.displayPhoneNumber)));
    if (matches.length === 0) fail("TARGET_PHONE_NOT_FOUND");
    if (matches.length !== 1) fail("AMBIGUOUS_TARGET_PHONE_BINDING");
    const phone = matches[0]!;
    if (input.session.phoneNumberId !== null && input.session.phoneNumberId !== phone.id) {
      fail("PHONE_NUMBER_ID_BINDING_MISMATCH");
    }
    if (phone.coexistenceState && !["COEXISTENCE", "CONNECTED", "READY"].includes(phone.coexistenceState)) {
      fail("COEXISTENCE_STATE_NOT_READY");
    }

    await this.credentials.store({
      companyId: input.companyId,
      businessId: input.expectedBusinessId,
      wabaId: input.session.wabaId,
      phoneNumberId: phone.id,
      accessToken: token,
    });
    const evidence: CoexistenceOnboardingEvidence = {
      schemaVersion: "1.0.0",
      mode: "WHATSAPP_BUSINESS_APP_COEXISTENCE",
      completionEvent: WHATSAPP_BUSINESS_APP_ONBOARDING_FINISH,
      companyId: input.companyId,
      businessId: input.expectedBusinessId,
      wabaId: input.session.wabaId,
      phoneNumberId: phone.id,
      displayPhoneNumber: phone.displayPhoneNumber,
      grantedScopes: scopes,
      credentialStored: true,
      registrationMutationPerformed: false,
      productionWebhookMutationPerformed: false,
      messageSent: false,
    };
    assertNoSecrets(evidence, "WhatsApp coexistence onboarding evidence", [token, input.authorizationCode]);
    return evidence;
  }
}

export class DisabledCoexistenceProvider implements CoexistenceProviderPort {
  private unavailable(): never { return fail("EXTERNAL_META_CONFIGURATION_REQUIRED"); }
  async exchangeAuthorizationCode(): Promise<never> { return this.unavailable(); }
  async inspectWaba(): Promise<never> { return this.unavailable(); }
  async discoverPhoneNumbers(): Promise<never> { return this.unavailable(); }
}

export class DisabledWhatsAppCredentialStore implements WhatsAppCredentialStorePort {
  async store(): Promise<never> { return fail("SECURE_CREDENTIAL_STORE_REQUIRED"); }
}
