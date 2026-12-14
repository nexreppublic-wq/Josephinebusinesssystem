export const PLAYBOOK_MONETARY: RegExp;
export const PLAYBOOK_CODE_FORMAT: RegExp;
type Translate = (key: string, variables?: Record<string, string | number>) => string;
export type PlaybookFormNotice = { kind: "shortKeyword" | "longKeyword" | "noKeyword"; line: number; keyword?: string };
export type PlaybookFormIssue = { field: "stages" | "doNotTeachFree" | "handoffRules"; line: number; reason: "MONEY" | "CODE_FORMAT"; limit: null };
export type PlaybookFormLines = { stages: number[]; doNotTeachFree: number[]; handoffRules: number[] };
export function playbookFormParse(data: { get(name: string): unknown }): {
  playbook: {
    mode: string;
    stages: { stageId: string; goal: string; questions: string[] }[];
    doNotTeachFree: string[];
    followUpMaxCount: number;
    handoffRules: { ruleId: string; label: string; keywords: string[] }[];
  };
  lines: PlaybookFormLines;
  notices: PlaybookFormNotice[];
  issue: PlaybookFormIssue | null;
};
export function playbookNoticeText(notices: readonly PlaybookFormNotice[], t: Translate): string;
export function playbookErrorText(error: unknown, t: Translate, lines?: PlaybookFormLines | null): string;
