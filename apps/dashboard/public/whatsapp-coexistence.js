const TRUSTED_META_ORIGINS = new Set(["https://www.facebook.com", "https://web.facebook.com"]);

function trustedOrigin(origin) {
  try { return TRUSTED_META_ORIGINS.has(new URL(origin).origin); } catch { return false; }
}

function parsedData(data) {
  if (typeof data !== "string") return data;
  try { return JSON.parse(data); } catch { return null; }
}

export function createWhatsAppBusinessAppCoexistenceLauncher(input) {
  const { windowObject, facebookSdk, configId, onAuthorizationCode, onSessionEvent, onCancelled, onError } = input;
  if (!windowObject || !facebookSdk || !/^[0-9]+$/.test(configId)) throw new Error("INVALID_COEXISTENCE_LAUNCHER_CONFIGURATION");
  const listener = (event) => {
    if (!trustedOrigin(event.origin)) return;
    const data = parsedData(event.data);
    if (!data || data.type !== "WA_EMBEDDED_SIGNUP") return;
    if (data.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") onSessionEvent(data);
    else if (data.event === "CANCEL") onCancelled({ currentStep: data.data?.current_step ?? null });
    else if (data.event === "ERROR") onError({ code: "EMBEDDED_SIGNUP_ERROR" });
    else onError({ code: "UNEXPECTED_EMBEDDED_SIGNUP_EVENT" });
  };
  windowObject.addEventListener("message", listener);
  return {
    launch() {
      facebookSdk.login((response) => {
        const code = response?.authResponse?.code;
        if (typeof code === "string" && code.length > 0) onAuthorizationCode(code);
        else onCancelled({ currentStep: null });
      }, {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: {
          setup: {},
          featureType: "whatsapp_business_app_onboarding",
          sessionInfoVersion: "3",
        },
      });
    },
    dispose() { windowObject.removeEventListener("message", listener); },
  };
}
