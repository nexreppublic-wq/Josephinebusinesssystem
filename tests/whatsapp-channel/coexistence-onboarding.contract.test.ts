import assert from "node:assert/strict";
import test from "node:test";

import { createWhatsAppBusinessAppCoexistenceLauncher } from "../../apps/dashboard/public/whatsapp-coexistence.js";
import {
  CoexistenceOnboardingError,
  WhatsAppCoexistenceOnboardingService,
  buildCoexistenceLoginOptions,
  captureTransientAuthorizationCode,
  isTrustedMetaEmbeddedSignupOrigin,
  parseCoexistenceSessionMessage,
  type CoexistenceProviderPort,
  type WhatsAppCredentialStorePort,
} from "../../integrations/whatsapp-cloud/coexistence-embedded-signup.js";

const WABA_ID = "30001";
const BUSINESS_ID = "20001";
const PHONE_ID = "40001";
const TARGET_PHONE = "0160000000";
const AUTH_CODE = "synthetic-code-123456";
const ACCESS_TOKEN = "synthetic-access-token-never-evidence-123456";

class FakeProvider implements CoexistenceProviderPort {
  exchangeCalls = 0;
  inspectCalls = 0;
  phoneCalls = 0;
  exchangeOutcome: "DEFINITIVE_SUCCESS" | "DEFINITIVE_REJECTION" | "UNCERTAIN" = "DEFINITIVE_SUCCESS";
  wabaId = WABA_ID;
  businessId = BUSINESS_ID;
  phoneNumbers = [{ id: PHONE_ID, displayPhoneNumber: TARGET_PHONE, coexistenceState: "COEXISTENCE" }];

  async exchangeAuthorizationCode() {
    this.exchangeCalls++;
    return { outcome: this.exchangeOutcome, accessToken: ACCESS_TOKEN,
      grantedScopes: ["whatsapp_business_management", "whatsapp_business_messaging"] };
  }
  async inspectWaba() {
    this.inspectCalls++;
    return { outcome: "DEFINITIVE_SUCCESS" as const, wabaId: this.wabaId, businessId: this.businessId };
  }
  async discoverPhoneNumbers() {
    this.phoneCalls++;
    return { outcome: "DEFINITIVE_SUCCESS" as const, phoneNumbers: structuredClone(this.phoneNumbers) };
  }
}

class FakeCredentialStore implements WhatsAppCredentialStorePort {
  calls = 0;
  tokenSeen: string | null = null;
  async store(input: { accessToken: string }) {
    this.calls++;
    this.tokenSeen = input.accessToken;
    return { stored: true as const };
  }
}

const finished = () => ({
  state: "FINISHED" as const,
  wabaId: WABA_ID,
  phoneNumberId: PHONE_ID,
  businessId: BUSINESS_ID,
});

const completionInput = () => ({
  companyId: "company-final-master",
  expectedBusinessId: BUSINESS_ID,
  approvedTargetPhoneAliases: [TARGET_PHONE, "+60160000000"],
  prohibitedWabaIds: ["99901"],
  authorizationCode: AUTH_CODE,
  session: finished(),
});

function expectCode(code: string) {
  return (error: unknown) => error instanceof CoexistenceOnboardingError && error.code === code;
}

test("coexistence login configuration uses the exact Business App selector and code flow", () => {
  assert.deepEqual(buildCoexistenceLoginOptions("12345"), {
    config_id: "12345",
    response_type: "code",
    override_default_response_type: true,
    extras: { setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3" },
  });
  assert.equal(captureTransientAuthorizationCode({ authResponse: { code: AUTH_CODE } }), AUTH_CODE);
  assert.throws(() => captureTransientAuthorizationCode({ authResponse: null }), expectCode("AUTHORIZATION_CODE_NOT_RETURNED"));
});

test("only exact trusted Meta origins and coexistence completion are accepted", () => {
  assert.equal(isTrustedMetaEmbeddedSignupOrigin("https://www.facebook.com"), true);
  assert.equal(isTrustedMetaEmbeddedSignupOrigin("https://web.facebook.com"), true);
  assert.equal(isTrustedMetaEmbeddedSignupOrigin("https://evilfacebook.com"), false);
  assert.equal(isTrustedMetaEmbeddedSignupOrigin("http://www.facebook.com"), false);
  const event = { type: "WA_EMBEDDED_SIGNUP", event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
    data: { waba_id: WABA_ID, phone_number_id: PHONE_ID, business_id: BUSINESS_ID } };
  assert.deepEqual(parseCoexistenceSessionMessage("https://www.facebook.com", JSON.stringify(event)), finished());
  assert.throws(() => parseCoexistenceSessionMessage("https://evilfacebook.com", event), expectCode("UNTRUSTED_EMBEDDED_SIGNUP_ORIGIN"));
  assert.throws(() => parseCoexistenceSessionMessage("https://www.facebook.com",
    { ...event, event: "FINISH" }), expectCode("COEXISTENCE_COMPLETION_EVENT_REQUIRED"));
  assert.throws(() => parseCoexistenceSessionMessage("https://www.facebook.com",
    { ...event, data: {} }), expectCode("WABA_ID_REQUIRED"));
  assert.deepEqual(parseCoexistenceSessionMessage("https://www.facebook.com",
    { type: "WA_EMBEDDED_SIGNUP", event: "CANCEL", data: { current_step: "phone_number" } }),
  { state: "CANCELLED", currentStep: "phone_number" });
  assert.deepEqual(parseCoexistenceSessionMessage("https://www.facebook.com",
    { type: "WA_EMBEDDED_SIGNUP", event: "ERROR", data: { error_message: "hidden" } }),
  { state: "ERROR", errorCode: "EMBEDDED_SIGNUP_ERROR" });
});

test("onboarding deterministically discovers and binds only the approved target without leaking secrets", async () => {
  const provider = new FakeProvider();
  const credentials = new FakeCredentialStore();
  const evidence = await new WhatsAppCoexistenceOnboardingService(provider, credentials).complete(completionInput());
  assert.equal(evidence.mode, "WHATSAPP_BUSINESS_APP_COEXISTENCE");
  assert.equal(evidence.wabaId, WABA_ID);
  assert.equal(evidence.phoneNumberId, PHONE_ID);
  assert.equal(evidence.displayPhoneNumber, TARGET_PHONE);
  assert.equal(evidence.registrationMutationPerformed, false);
  assert.equal(evidence.productionWebhookMutationPerformed, false);
  assert.equal(evidence.messageSent, false);
  assert.equal(credentials.calls, 1);
  assert.equal(credentials.tokenSeen, ACCESS_TOKEN);
  assert.doesNotMatch(JSON.stringify(evidence), new RegExp(ACCESS_TOKEN));
  assert.doesNotMatch(JSON.stringify(evidence), new RegExp(AUTH_CODE));
});

test("wrong number, old WABA, business mismatch, missing discovery and ambiguous binding fail closed", async () => {
  {
    const provider = new FakeProvider();
    provider.phoneNumbers = [{ id: "40002", displayPhoneNumber: "0160000001", coexistenceState: "COEXISTENCE" }];
    await assert.rejects(new WhatsAppCoexistenceOnboardingService(provider, new FakeCredentialStore()).complete(completionInput()),
      expectCode("TARGET_PHONE_NOT_FOUND"));
  }
  {
    const input = completionInput(); input.prohibitedWabaIds = [WABA_ID];
    const provider = new FakeProvider();
    await assert.rejects(new WhatsAppCoexistenceOnboardingService(provider, new FakeCredentialStore()).complete(input),
      expectCode("PROHIBITED_LEGACY_WABA_BINDING"));
    assert.equal(provider.exchangeCalls, 0);
  }
  {
    const provider = new FakeProvider(); provider.businessId = "29999";
    await assert.rejects(new WhatsAppCoexistenceOnboardingService(provider, new FakeCredentialStore()).complete(completionInput()),
      expectCode("BUSINESS_BINDING_MISMATCH"));
  }
  {
    const provider = new FakeProvider(); provider.phoneNumbers = [];
    await assert.rejects(new WhatsAppCoexistenceOnboardingService(provider, new FakeCredentialStore()).complete(completionInput()),
      expectCode("TARGET_PHONE_NOT_FOUND"));
    assert.equal(provider.phoneCalls, 1);
  }
  {
    const provider = new FakeProvider();
    provider.phoneNumbers = [
      { id: PHONE_ID, displayPhoneNumber: TARGET_PHONE, coexistenceState: "COEXISTENCE" },
      { id: "40002", displayPhoneNumber: "+60 16-000 0000", coexistenceState: "COEXISTENCE" },
    ];
    await assert.rejects(new WhatsAppCoexistenceOnboardingService(provider, new FakeCredentialStore()).complete(completionInput()),
      expectCode("AMBIGUOUS_TARGET_PHONE_BINDING"));
  }
});

test("uncertain provider result is not retried", async () => {
  const provider = new FakeProvider(); provider.exchangeOutcome = "UNCERTAIN";
  await assert.rejects(new WhatsAppCoexistenceOnboardingService(provider, new FakeCredentialStore()).complete(completionInput()),
    expectCode("UNKNOWN_RESULT_NO_RETRY"));
  assert.equal(provider.exchangeCalls, 1);
  assert.equal(provider.inspectCalls, 0);
  assert.equal(provider.phoneCalls, 0);
});

test("browser launcher captures only transient code, validates events and never stores or logs secrets", () => {
  const listeners = new Map<string, (event: { origin: string; data: unknown }) => void>();
  let loginOptions: Record<string, unknown> | null = null;
  const codes: string[] = [];
  const sessions: unknown[] = [];
  const errors: unknown[] = [];
  const launcher = createWhatsAppBusinessAppCoexistenceLauncher({
    windowObject: {
      addEventListener(type: string, listener: (event: { origin: string; data: unknown }) => void) { listeners.set(type, listener); },
      removeEventListener(type: string) { listeners.delete(type); },
    },
    facebookSdk: { login(callback, options) { loginOptions = options; callback({ authResponse: { code: AUTH_CODE } }); } },
    configId: "12345",
    onAuthorizationCode: (code) => codes.push(code),
    onSessionEvent: (event) => sessions.push(event),
    onCancelled: (event) => errors.push(event),
    onError: (event) => errors.push(event),
  });
  launcher.launch();
  assert.deepEqual(codes, [AUTH_CODE]);
  const capturedOptions = loginOptions as unknown as { extras: { featureType: string } };
  assert.equal(capturedOptions.extras.featureType, "whatsapp_business_app_onboarding");
  listeners.get("message")?.({ origin: "https://evilfacebook.com", data: { type: "WA_EMBEDDED_SIGNUP",
    event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", data: { waba_id: WABA_ID } } });
  assert.equal(sessions.length, 0);
  listeners.get("message")?.({ origin: "https://www.facebook.com", data: { type: "WA_EMBEDDED_SIGNUP",
    event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", data: { waba_id: WABA_ID } } });
  assert.equal(sessions.length, 1);
  assert.equal(errors.length, 0);
  launcher.dispose();
  assert.equal(listeners.size, 0);
});
