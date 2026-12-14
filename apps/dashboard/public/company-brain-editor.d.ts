export interface CompanyBrainEditorField { ref: string; group: string; price: boolean; kind: "text" | "list"; question: string; value: string | string[] }
export interface CompanyBrainEditorData { base: { versionId: string; packageId: string; packageDigest: string; brainRevision: string }; origin: "PORTAL" | "DASHBOARD"; fields: CompanyBrainEditorField[] }
export interface CompanyBrainEditorPreview { newBrainRevision: string; changes: Array<{ ref: string; group: string; question: string; price: boolean; before: string | string[]; after: string | string[] }> }
export function companyBrainEditorMarkup(data: CompanyBrainEditorData, lang?: "zh" | "en"): string;
export function companyBrainDiffMarkup(preview: CompanyBrainEditorPreview, lang?: "zh" | "en"): string;
export function mountCompanyBrainEditor(context: { root: HTMLElement; api: (path: string, options?: unknown) => Promise<any>; notify?: (text: string) => void; refresh?: () => Promise<void>; language: string }): Promise<void>;
