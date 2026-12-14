// v2.3.3 sales playbook form (Owner decision 2026-11-09): tidy what was typed instead of refusing a format, and turn a
// refused save into "which box, which line, why". The server checks every field again; amounts and code-like text are
// still refused there, and the fixed Human handoff rules cannot be changed from this form.
const KEYWORD_MIN = 2, KEYWORD_MAX = 40;
const squash = (value) => String(value ?? "").replace(/[\s　]+/gu, " ").trim();
const rows = (text) => String(text ?? "").split(/\r?\n/).map((line, index) => ({ text: squash(line), line: index + 1 })).filter((row) => row.text);
// A line with a colon lists its keywords after it; a line without one is split on punctuation and "或者/或是/以及".
const LISTED_KEYWORDS = /[,，、;；]+/u, SENTENCE_KEYWORDS = /[,，、;；/|｜。.!！?？]+|或者|或是|以及/u;

// Same rules as PLAYBOOK_MONETARY / PLAYBOOK_CODE_FORMAT in sales-playbook.ts (a test pins them equal).
export const PLAYBOOK_MONETARY = /(?:\b(?:RM|MYR|USD|SGD)\s*\d|\d(?:[\d,.]*\d)?\s*(?:RM|MYR|USD|SGD)\b|[$€£]\s*\d|\d\s*(?:元|块|令吉))/iu;
export const PLAYBOOK_CODE_FORMAT = /\{\s*"|\[\s*\{|```/u;
const BOX_FIELD = { stages: "stages", doNotTeachFree: "doNotTeachFree", handoffs: "handoffRules" };

/** Reviewer 2 (fae7931 NO-GO): every whole line of every box is checked for an amount (first) or code-like text
 * before anything is skipped or dropped. Returns the box, its line and the reason, or null. */
function unsafeLine(data) {
  for (const [reason, pattern] of [["MONEY", PLAYBOOK_MONETARY], ["CODE_FORMAT", PLAYBOOK_CODE_FORMAT]]) {
    for (const [box, field] of Object.entries(BOX_FIELD)) {
      const row = String(data.get(box) ?? "").split(/\r?\n/).findIndex((line) => pattern.test(line));
      if (row >= 0) return { field, line: row + 1, reason, limit: null };
    }
  }
  return null;
}

/** Form data → { playbook, lines, notices, issue }. `issue` (box line, reason) means "do not send": a line holds an
 * amount or code-like text. `lines` maps each sent item back to its line in the box; `notices` lists what was
 * tidied (skipped keywords, a line without any keyword). */
export function playbookFormParse(data) {
  const issue = unsafeLine(data);
  const lines = { stages: [], doNotTeachFree: [], handoffRules: [] }, notices = [];
  const stages = [];
  for (const row of rows(data.get("stages"))) {
    const at = row.text.search(/[|｜]/u);
    const questions = (at >= 0 ? row.text.slice(at + 1) : "").split(/[；;|｜]/u).map(squash).filter(Boolean);
    const goal = squash(at >= 0 ? row.text.slice(0, at) : row.text) || questions.shift();
    if (!goal) continue;
    stages.push({ stageId: `stage-${stages.length + 1}`, goal, questions });
    lines.stages.push(row.line);
  }
  const doNotTeachFree = rows(data.get("doNotTeachFree")).map((row) => { lines.doNotTeachFree.push(row.line); return row.text; });
  const handoffRules = [];
  for (const row of rows(data.get("handoffs"))) {
    const at = row.text.search(/[:：]/u);
    const label = squash(at >= 0 ? row.text.slice(0, at) : row.text);
    const pieces = (at >= 0 ? row.text.slice(at + 1) : row.text).split(at >= 0 ? LISTED_KEYWORDS : SENTENCE_KEYWORDS).map(squash).filter(Boolean);
    const seen = new Set(), keywords = [];
    for (const piece of pieces) {
      const length = [...piece].length;
      if (length < KEYWORD_MIN) { notices.push({ kind: "shortKeyword", line: row.line, keyword: piece }); continue; }
      if (length > KEYWORD_MAX) { notices.push({ kind: "longKeyword", line: row.line }); continue; }
      const folded = piece.toLocaleLowerCase("en-US");
      if (!seen.has(folded)) { seen.add(folded); keywords.push(piece); }
    }
    if (!keywords.length) { notices.push({ kind: "noKeyword", line: row.line }); continue; }
    handoffRules.push({ ruleId: `rule-${handoffRules.length + 1}`, label: label || keywords.join(", "), keywords });
    lines.handoffRules.push(row.line);
  }
  const followUps = squash(data.get("followUpMaxCount"));
  return { playbook: { mode: String(data.get("mode")), stages, doNotTeachFree, followUpMaxCount: followUps === "" ? 2 : Number(followUps), handoffRules },
    lines, notices, issue };
}

/** The tidy-up notices as one sentence, or "" when nothing was changed. */
export function playbookNoticeText(notices, t) {
  if (!notices?.length) return "";
  return t("sales.playbookAdjusted", { items: notices.map((notice) => t(`sales.playbookAdjust.${notice.kind}`,
    { line: notice.line, keyword: notice.keyword ?? "" })).join("；") });
}

const FIELD_BOX = { handoffRules: "handoffs" };
const CODE_TEXT = { PLAYBOOK_ACTIVE_BRAIN_REQUIRED: "activeBrain", WORKFLOW_NOT_EDITABLE: "notEditable",
  BUSINESS_FACT_OVERRIDE_FORBIDDEN: "MONEY", INTERNAL_JSON_NOT_ACCEPTED: "CODE_FORMAT" };

/** A refused save as "box, line N: reason". `lines` is what playbookFormParse returned for the request that failed. */
export function playbookErrorText(error, t, lines = null) {
  const v = error?.validation;
  if (v && typeof v.field === "string" && typeof v.reason === "string") {
    const sent = typeof v.line === "number" ? v.line : null;
    const line = sent === null ? null : (lines?.[v.field]?.[sent - 1] ?? sent);
    const where = t(`sales.playbookError.field.${FIELD_BOX[v.field] ?? v.field}`) + (line === null ? "" : t("sales.playbookError.line", { line }));
    return t("sales.playbookError.format", { where, reason: t(`sales.playbookError.${v.reason}`, { limit: v.limit ?? "" }) });
  }
  const known = CODE_TEXT[error?.code];
  return known ? t(`sales.playbookError.${known}`) : (error?.message || t("sales.playbookError.INVALID"));
}
