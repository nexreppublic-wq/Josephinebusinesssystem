export interface ExtensionAreaData {
  extensions?: Array<{ id: string; displayName: string; page: string | null; employees?: string[] }>;
  disabled?: Array<{ id: string | null; code: string }>;
}
export function extensionAreaMarkup(data: ExtensionAreaData | null, lang?: "zh" | "en"): string;
export function mountExtensionArea(context: { app: HTMLElement; api: (path: string) => Promise<unknown>; language: string }): Promise<void>;
