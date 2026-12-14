export function chatInputError(message: unknown, language: string): string;
export function chatVisibleContent(item: {
  senderType: string;
  content: string;
  metadata?: { approvalId?: string | null; nextAction?: string; approvalOutputType?: string | null; approvalStatus?: string | null; providerFailureCode?:string;model?:string|null };
}, language: string, t?: (key: string) => string): string;
