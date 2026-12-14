export function createWhatsAppBusinessAppCoexistenceLauncher(input: {
  windowObject: {
    addEventListener(type: string, listener: (event: { origin: string; data: unknown }) => void): void;
    removeEventListener(type: string, listener: (event: { origin: string; data: unknown }) => void): void;
  };
  facebookSdk: { login(callback: (response: unknown) => void, options: Record<string, unknown>): void };
  configId: string;
  onAuthorizationCode(code: string): void;
  onSessionEvent(event: unknown): void;
  onCancelled(event: { currentStep: string | null }): void;
  onError(event: { code: string }): void;
}): { launch(): void; dispose(): void };
