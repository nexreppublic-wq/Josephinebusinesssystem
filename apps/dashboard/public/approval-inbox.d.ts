export const ApprovalInboxFilterRegistry: Map<string, { label: string; matches: (item: any) => boolean }>;
export function pendingInboxItems(rows: any[], filter?: string): any[];
export function compactApprovalCard(item: any, helpers: any): string;
export function approvalInboxContent(rows: any[], helpers: any, filter?: string): string;
