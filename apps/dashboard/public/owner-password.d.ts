export interface OwnerPasswordStatus { supported: boolean }
export function ownerPasswordCodes(): string[];
export function ownerPasswordMessage(code: string, language?: "zh" | "en" | string): string;
export function ownerPasswordMarkup(status: OwnerPasswordStatus | null, language?: "zh" | "en" | string): string;
export function mountOwnerPassword(context: {
  app: HTMLElement;
  language?: string;
  notify?: (text: string) => void;
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
  navigate?: (url: string) => void;
}): Promise<void>;
