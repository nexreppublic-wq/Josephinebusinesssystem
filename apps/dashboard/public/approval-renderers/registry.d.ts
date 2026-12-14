export interface ReviewOutput { outputType: string; payload: unknown; advertisingAssets?:Record<string,any>[]; }
export type ApprovalRenderer = (payload: unknown, language: string) => string;
export const ApprovalOutputRendererRegistry: Map<string, ApprovalRenderer>;
export function registerApprovalRenderer(outputType: string, renderer: ApprovalRenderer): void;
export function renderApprovalOutput(output: ReviewOutput, language: string): string;
