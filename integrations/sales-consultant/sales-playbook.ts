import { z } from "zod";

/**
 * Sales playbook (sales_workflow_versions.definition schema 1.1.0). Standalone on purpose: the Owner WhatsApp
 * sales port reads it without importing the Frozen Student Sales runtime or its workflow configuration gate.
 * A playbook shapes how the AI guides the conversation; it never relaxes a hard safety gate (price grounding,
 * P21 Human-approval drafts, Human requests, the nine mandatory handoff signals) and may only add handoffs.
 */
export const SALES_WORKFLOW_PLAYBOOK_VERSION = "1.1.0" as const;
export const SALES_PLAYBOOK_MODES = ["DIRECT_CLOSE", "QA_GUIDE", "BOOKING", "CUSTOM"] as const;

// Playbook text may never carry a price, amount or currency (those come from Company Brain), nor internal JSON.
export const PLAYBOOK_MONETARY = /(?:\b(?:RM|MYR|USD|SGD)\s*\d|\d(?:[\d,.]*\d)?\s*(?:RM|MYR|USD|SGD)\b|[$€£]\s*\d|\d\s*(?:元|块|令吉))/iu;
export const PLAYBOOK_CODE_FORMAT = /\{\s*"|\[\s*\{|```/u;
const playbookText = (max: number) => z.string().trim().min(1).max(max)
  .refine((value) => !PLAYBOOK_CODE_FORMAT.test(value), { message: "PLAYBOOK_JSON_NOT_ACCEPTED" })
  .refine((value) => !PLAYBOOK_MONETARY.test(value), { message: "PLAYBOOK_MONETARY_TEXT_FORBIDDEN" });

/** v2.3.3 (Owner decision 2026-11-09): wider limits; stages, doNotTeachFree and handoffRules may be empty.
 * Money amounts and code-like text are still refused, and the fixed handoff contract below is unchanged. */
export const PLAYBOOK_LIMITS = Object.freeze({ stages: 20, goal: 500, questions: 10, question: 300, doNotTeachFree: 30,
  doNotTeachFreeItem: 300, handoffRules: 30, label: 300, keywords: 30, keyword: 40, keywordMin: 2 });

export const SalesPlaybookFieldsShape = {
  mode: z.enum(SALES_PLAYBOOK_MODES),
  stages: z.array(z.object({
    stageId: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,39}$/u),
    goal: playbookText(PLAYBOOK_LIMITS.goal),
    questions: z.array(playbookText(PLAYBOOK_LIMITS.question)).max(PLAYBOOK_LIMITS.questions),
  }).strict()).max(PLAYBOOK_LIMITS.stages),
  doNotTeachFree: z.array(playbookText(PLAYBOOK_LIMITS.doNotTeachFreeItem)).max(PLAYBOOK_LIMITS.doNotTeachFree),
  followUpMaxCount: z.number().int().min(0).max(5),
  handoffRules: z.array(z.object({
    ruleId: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,39}$/u),
    label: playbookText(PLAYBOOK_LIMITS.label),
    keywords: z.array(playbookText(PLAYBOOK_LIMITS.keyword).refine((value) => [...value].length >= PLAYBOOK_LIMITS.keywordMin,
      { message: "PLAYBOOK_KEYWORD_TOO_SHORT" })).min(1).max(PLAYBOOK_LIMITS.keywords),
  }).strict()).max(PLAYBOOK_LIMITS.handoffRules),
};

export function refinePlaybook(playbook: { stages: { stageId: string }[]; handoffRules: { ruleId: string }[] }, context: z.RefinementCtx) {
  const stageIds = playbook.stages.map((stage) => stage.stageId);
  if (new Set(stageIds).size !== stageIds.length) context.addIssue({ code: "custom", path: ["stages"], message: "Playbook stage IDs must be unique." });
  const ruleIds = playbook.handoffRules.map((rule) => rule.ruleId);
  if (new Set(ruleIds).size !== ruleIds.length) context.addIssue({ code: "custom", path: ["handoffRules"], message: "Handoff rule IDs must be unique." });
}

export const SalesPlaybookFieldsSchema = z.object(SalesPlaybookFieldsShape).strict().superRefine(refinePlaybook);
export type SalesPlaybookFields = z.infer<typeof SalesPlaybookFieldsSchema>;

/** Same nine signals as MANDATORY_HANDOFF_SIGNALS in sales-workflow-configuration.ts (a test pins them equal). */
export const PLAYBOOK_MANDATORY_HANDOFF_SIGNALS = ["PURCHASE_INTENT", "PAYMENT", "DISCOUNT", "COMPLAINT", "STRONG_EMOTION",
  "HIGH_RISK_COMMITMENT", "UNSUPPORTED_BUSINESS_FACT", "HUMAN_REQUEST", "UNKNOWN"] as const;
/** The fixed Human handoff contract. Always written by the service; no setting can change it. */
export function fixedPlaybookHandoff() {
  return { mandatorySignals: [...PLAYBOOK_MANDATORY_HANDOFF_SIGNALS], aiStopRequired: true as const,
    humanTakeoverRequired: true as const, returnToAiRequiresResolvedSignal: true as const };
}

/** Complete sales_workflow_versions.definition for schema 1.1.0 (independent of the legacy 1.0.0 workflow shape). */
export const SalesPlaybookDefinitionSchema = z.object({
  schemaVersion: z.literal(SALES_WORKFLOW_PLAYBOOK_VERSION),
  ...SalesPlaybookFieldsShape,
  handoff: z.object({
    mandatorySignals: z.array(z.enum(PLAYBOOK_MANDATORY_HANDOFF_SIGNALS)).length(PLAYBOOK_MANDATORY_HANDOFF_SIGNALS.length)
      .refine((items) => new Set(items).size === PLAYBOOK_MANDATORY_HANDOFF_SIGNALS.length),
    aiStopRequired: z.literal(true),
    humanTakeoverRequired: z.literal(true),
    returnToAiRequiresResolvedSignal: z.literal(true),
  }).strict(),
}).strict().superRefine(refinePlaybook);
export type SalesPlaybookDefinition = z.infer<typeof SalesPlaybookDefinitionSchema>;

export function salesPlaybookDefinition(playbook: SalesPlaybookFields): SalesPlaybookDefinition {
  return SalesPlaybookDefinitionSchema.parse({ schemaVersion: SALES_WORKFLOW_PLAYBOOK_VERSION, ...playbook, handoff: fixedPlaybookHandoff() });
}

/** The validated playbook of a 1.1.0 definition; null for any other schema version (1.0.0 has none). Throws if malformed. */
export function salesPlaybookFromDefinition(definition: unknown): SalesPlaybookFields | null {
  const value = definition as Record<string, unknown> | null;
  if (!value || typeof value !== "object" || value.schemaVersion !== SALES_WORKFLOW_PLAYBOOK_VERSION) return null;
  const parsed = SalesPlaybookDefinitionSchema.parse(value);
  return { mode: parsed.mode, stages: parsed.stages, doNotTeachFree: parsed.doNotTeachFree,
    followUpMaxCount: parsed.followUpMaxCount, handoffRules: parsed.handoffRules };
}

function escaped(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/** Case-insensitive keyword match. An English edge must be a whole word (`price` does not hit `priceless`,
 * `paid` does not hit `unpaid`); Chinese and other non-Latin keywords still match anywhere in the text. */
export function playbookKeywordMatches(customerText: string, keyword: string): boolean {
  const word = keyword.trim().toLocaleLowerCase("en-US");
  if (!word) return false;
  const before = /^[A-Za-z]/.test(word) ? "(?<![A-Za-z])" : "", after = /[A-Za-z]$/.test(word) ? "(?![A-Za-z])" : "";
  return new RegExp(`${before}${escaped(word)}${after}`, "u").test(customerText.toLocaleLowerCase("en-US"));
}

/** First handoff rule whose keyword appears in the customer text; the Owner's own keywords are used as written.
 * Playbooks can only add handoffs. */
export function matchedPlaybookHandoff(playbook: SalesPlaybookFields, customerText: string) {
  return playbook.handoffRules.find((rule) => rule.keywords.some((keyword) => playbookKeywordMatches(customerText, keyword))) ?? null;
}

/** Mode templates (not industry specific). Courses, dates and payment details always come from Company Brain. */
export const SALES_PLAYBOOK_TEMPLATES: Readonly<Record<Exclude<SalesPlaybookFields["mode"], "CUSTOM">, SalesPlaybookFields>> = Object.freeze({
  DIRECT_CLOSE: {
    mode: "DIRECT_CLOSE",
    stages: [
      { stageId: "welcome", goal: "第一则讯息就欢迎客户，并介绍课程／服务内容和可选的日期时间（只用已确认的资料）", questions: ["您想选哪一天？"] },
      { stageId: "answer-and-return", goal: "客户回覆时先回答他的问题，再拉回「选哪一天」", questions: ["这几个日期里，您方便哪一天？"] },
      { stageId: "hesitation", goal: "客户犹豫时，发统一的学员作品和「免费AI工具」（只用已确认的内容），再问方便的日期", questions: [] },
      { stageId: "close", goal: "客户确定要报名后，提供付款资料和报名表格；资料只问一次；收款必须由真人确认", questions: ["请填写报名表格，我们会尽快为您确认。"] },
    ],
    doNotTeachFree: ["不在对话里免费教完整课程内容或一步步教学", "不发送付费教材或内部资料"],
    followUpMaxCount: 2,
    handoffRules: [{ ruleId: "payment-proof", label: "客户表示已付款或发来付款凭证（收款必须真人确认）",
      keywords: ["已付款", "已转账", "已经付", "付款截图", "转账截图", "already paid", "have paid", "transferred"] }],
  },
  QA_GUIDE: {
    mode: "QA_GUIDE",
    stages: [
      { stageId: "discover", goal: "先了解客户的需求和目标，不急着推荐", questions: ["您想解决什么问题？", "您目前的经验程度如何？"] },
      { stageId: "recommend", goal: "根据客户的需求推荐最合适的课程／服务（只用已确认的资料）", questions: ["这个方向符合您的需要吗？"] },
      { stageId: "next-step", goal: "客户有兴趣时，说明下一步怎么报名", questions: [] },
    ],
    doNotTeachFree: ["不在对话里免费教完整内容"],
    followUpMaxCount: 2,
    handoffRules: [],
  },
  BOOKING: {
    mode: "BOOKING",
    stages: [
      { stageId: "understand", goal: "了解客户想预约的项目和偏好的时间", questions: ["您想预约哪一项？", "您方便的日期和时段是？"] },
      { stageId: "propose", goal: "从已确认的可选时间里提供选项（不编造时间）", questions: ["这几个时段哪个适合您？"] },
      { stageId: "confirm", goal: "客户选定时间后交给真人确认预约（AI 不直接确认名额）", questions: [] },
    ],
    doNotTeachFree: [],
    followUpMaxCount: 2,
    handoffRules: [{ ruleId: "reschedule-cancel", label: "改期或取消预约必须真人处理",
      keywords: ["改期", "取消预约", "reschedule", "cancel"] }],
  },
});

/** Which field, which line (1-based, as submitted) and why a save was refused. Fixed values only, never the typed text. */
export type SalesPlaybookIssue = {
  field: "stages" | "doNotTeachFree" | "followUpMaxCount" | "handoffRules" | "description";
  line: number | null;
  reason: "MONEY" | "CODE_FORMAT" | "TOO_MANY_LINES" | "TOO_MANY_QUESTIONS" | "TOO_MANY_KEYWORDS" | "TOO_LONG" | "FOLLOW_UP_RANGE" | "INVALID";
  limit: number | null;
};
type ListField = "stages" | "doNotTeachFree" | "handoffRules";

const tidy = (value: unknown) => typeof value === "string" ? value.replace(/[\s　]+/gu, " ").trim() : value;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Tidies the submitted lists the way the form does (spaces, empty items, 1-character and repeated keywords) and
 * remembers where each kept item was submitted, so a refusal names the right line. Anything malformed passes through
 * unchanged for the schema to refuse. */
function tidyLists(fields: Record<ListField, unknown>) {
  const origin: Record<ListField, number[]> = { stages: [], doNotTeachFree: [], handoffRules: [] };
  const keep = (field: ListField, items: unknown, map: (item: unknown) => unknown) => {
    if (!Array.isArray(items)) return items;
    const kept: unknown[] = [];
    items.forEach((item, index) => { const value = map(item); if (value !== null) { kept.push(value); origin[field].push(index); } });
    return kept;
  };
  const texts = (value: unknown) => Array.isArray(value) ? value.map(tidy).filter((item) => item !== "") : value;
  const stages = keep("stages", fields.stages, (stage) => {
    if (!record(stage)) return stage;
    let goal = tidy(stage.goal), questions = texts(stage.questions);
    if (goal === "" && Array.isArray(questions)) { if (!questions.length) return null; [goal, ...questions] = questions; }
    return { ...stage, goal, questions };
  });
  const doNotTeachFree = keep("doNotTeachFree", fields.doNotTeachFree, (item) => { const value = tidy(item); return value === "" ? null : value; });
  const handoffRules = keep("handoffRules", fields.handoffRules, (rule) => {
    if (!record(rule) || !Array.isArray(rule.keywords)) return rule;
    const seen = new Set<string>(), keywords: unknown[] = [];
    for (const item of rule.keywords.map(tidy)) {
      if (typeof item !== "string") { keywords.push(item); continue; }
      const folded = item.toLocaleLowerCase("en-US");
      if ([...item].length < PLAYBOOK_LIMITS.keywordMin || seen.has(folded)) continue;
      seen.add(folded); keywords.push(item);
    }
    if (!keywords.length) return null; // nothing left that could ever match
    const label = tidy(rule.label);
    return { ...rule, label: label === "" ? keywords.join(", ") : label, keywords };
  });
  return { lists: { stages, doNotTeachFree, handoffRules }, origin };
}

/** First money amount (checked first, over every field) or code-like text in any submitted string of the three lists,
 * including keywords and lines that tidying would skip. Line numbers are as submitted. Only the generated
 * stageId/ruleId are not read (they are pinned to [a-z0-9-] by the schema). */
function unsafeSubmittedText(fields: Record<ListField, unknown>): SalesPlaybookIssue | null {
  const strings = (value: unknown, depth = 0): string[] => depth > 4 ? [] : typeof value === "string" ? [value]
    : Array.isArray(value) ? value.flatMap((item) => strings(item, depth + 1))
      : record(value) ? Object.entries(value).filter(([key]) => key !== "stageId" && key !== "ruleId").flatMap(([, item]) => strings(item, depth + 1)) : [];
  for (const [reason, pattern] of [["MONEY", PLAYBOOK_MONETARY], ["CODE_FORMAT", PLAYBOOK_CODE_FORMAT]] as const) {
    for (const field of ["stages", "doNotTeachFree", "handoffRules"] as const) {
      const items = fields[field];
      if (!Array.isArray(items)) continue;
      const index = items.findIndex((item) => strings(item).some((text) => pattern.test(text)));
      if (index >= 0) return { field, line: index + 1, reason, limit: null };
    }
  }
  return null;
}

function playbookIssue(issues: readonly z.core.$ZodIssue[], origin: Record<ListField, number[]>, preferred: string | null): SalesPlaybookIssue | null {
  const issue = issues.find((item) => item.message === preferred) ?? issues[0];
  const field = issue?.path[0];
  if (field !== "stages" && field !== "doNotTeachFree" && field !== "handoffRules" && field !== "followUpMaxCount") return null;
  if (field === "followUpMaxCount") return { field, line: null, reason: "FOLLOW_UP_RANGE", limit: 5 };
  const index = issue!.path[1], line = typeof index === "number" ? (origin[field][index] ?? index) + 1 : null;
  const limit = issue!.code === "too_big" ? Number(issue!.maximum) : null;
  const reason: SalesPlaybookIssue["reason"] = issue!.message === "PLAYBOOK_MONETARY_TEXT_FORBIDDEN" ? "MONEY"
    : issue!.message === "PLAYBOOK_JSON_NOT_ACCEPTED" ? "CODE_FORMAT"
      : issue!.code !== "too_big" ? "INVALID"
        : issue!.path.length === 1 ? "TOO_MANY_LINES"
          : issue!.path.length === 3 && issue!.path[2] === "questions" ? "TOO_MANY_QUESTIONS"
            : issue!.path.length === 3 && issue!.path[2] === "keywords" ? "TOO_MANY_KEYWORDS" : "TOO_LONG";
  return { field, line, reason, limit };
}

/** Fills omitted fields from the mode template (CUSTOM leaves them empty) and validates. Returns an error code on failure. */
export function resolveSalesPlaybookFields(raw: unknown): { ok: true; value: SalesPlaybookFields }
  | { ok: false; code: string; issue: SalesPlaybookIssue | null } {
  const head = z.object({ mode: z.enum(SALES_PLAYBOOK_MODES) }).passthrough().safeParse(raw);
  if (!head.success) return { ok: false, code: "WORKFLOW_PLAYBOOK_INVALID", issue: null };
  const input = head.data as Record<string, unknown> & { mode: SalesPlaybookFields["mode"] };
  // Only the five playbook fields may be set; anything else (for example the fixed handoff contract) is refused.
  const allowed = new Set(["mode", "stages", "doNotTeachFree", "followUpMaxCount", "handoffRules"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) return { ok: false, code: "WORKFLOW_PLAYBOOK_INVALID", issue: null };
  const template = input.mode === "CUSTOM" ? null : SALES_PLAYBOOK_TEMPLATES[input.mode];
  const pick = (key: keyof SalesPlaybookFields, empty?: unknown) => input[key] !== undefined ? input[key] : template ? template[key] : empty;
  const submitted = { stages: pick("stages", []), doNotTeachFree: pick("doNotTeachFree", []), handoffRules: pick("handoffRules", []) };
  // Reviewer 2 (fae7931 NO-GO): money and code-like text are checked on everything submitted, before tidying can
  // drop a keyword or a whole line, so nothing unsafe is ever accepted by being tidied away first.
  const unsafe = unsafeSubmittedText(submitted);
  if (unsafe) return { ok: false, code: unsafe.reason === "MONEY" ? "BUSINESS_FACT_OVERRIDE_FORBIDDEN" : "INTERNAL_JSON_NOT_ACCEPTED", issue: unsafe };
  const { lists, origin } = tidyLists(submitted);
  const parsed = SalesPlaybookFieldsSchema.safeParse({ mode: input.mode, ...lists, followUpMaxCount: pick("followUpMaxCount") });
  if (parsed.success) return { ok: true, value: parsed.data };
  const has = (message: string) => parsed.error.issues.some((issue) => issue.message === message);
  const preferred = has("PLAYBOOK_MONETARY_TEXT_FORBIDDEN") ? "PLAYBOOK_MONETARY_TEXT_FORBIDDEN" : has("PLAYBOOK_JSON_NOT_ACCEPTED") ? "PLAYBOOK_JSON_NOT_ACCEPTED" : null;
  return { ok: false, code: preferred === "PLAYBOOK_MONETARY_TEXT_FORBIDDEN" ? "BUSINESS_FACT_OVERRIDE_FORBIDDEN"
    : preferred ? "INTERNAL_JSON_NOT_ACCEPTED" : "WORKFLOW_PLAYBOOK_INVALID", issue: playbookIssue(parsed.error.issues, origin, preferred) };
}
