// Sample employee logic (no AI, no network, no files): checks the settings, answers from the FAQ and builds
// a read-only booking report. api/index.ts wires it to the host; the Node tests import this file directly.

const LANGUAGES = ["zh", "en"];
const SLUG = /^[a-z][a-z0-9-]{0,47}$/;
export const LIMITS = Object.freeze({ name: 40, role: 60, line: 120, answer: 800, faq: 50, keywords: 10, keyword: 40, duties: 6, suggestions: 6, message: 1000 });
const isObject = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const safe = (value, limit) => typeof value === "string" && value.trim() && value.length <= limit && !/[<>]|javascript:|https?:\/\/|data:|sk-[A-Za-z0-9]/i.test(value) ? value.trim() : null;

function bilingual(value, fallback, path, problems, limit) {
  if (!isObject(value)) { problems.push(path); return { ...fallback }; }
  const result = {};
  for (const language of LANGUAGES) {
    result[language] = safe(value[language], limit);
    if (!result[language]) problems.push(`${path}.${language}`);
  }
  result.zh ??= result.en ?? fallback.zh; result.en ??= result.zh ?? fallback.en;
  return result;
}
function bilingualList(value, path, problems, limit, maximum) {
  const result = { zh: [], en: [] };
  if (!isObject(value)) { problems.push(path); return result; }
  for (const language of LANGUAGES) {
    const list = Array.isArray(value[language]) ? value[language] : (problems.push(`${path}.${language}`), []);
    if (list.length > maximum) problems.push(`${path}.${language}`);
    result[language] = list.slice(0, maximum).map(item => safe(item, limit)).filter(Boolean);
  }
  return result;
}

/** Checks the settings file. Never throws: invalid values fall back and are listed in `problems`. */
export function normalizeSettings(raw) {
  const problems = [];
  const source = isObject(raw) ? raw : (problems.push("settings"), {});
  const employeeId = typeof source.employeeId === "string" && SLUG.test(source.employeeId) ? source.employeeId : (problems.push("employeeId"), "sample-helper");
  const language = LANGUAGES.includes(source.language) ? source.language : "zh";
  const voice = isObject(source.voice) ? source.voice : (problems.push("voice"), {});
  const faq = (Array.isArray(source.faq) ? source.faq : (problems.push("faq"), [])).slice(0, LIMITS.faq).flatMap((item, index) => {
    const keywords = isObject(item) && Array.isArray(item.keywords) ? item.keywords.slice(0, LIMITS.keywords).map(word => safe(word, LIMITS.keyword)).filter(Boolean).map(word => word.toLowerCase()) : [];
    if (!keywords.length) { problems.push(`faq[${index}].keywords`); return []; }
    return [{ keywords, answer: bilingual(item.answer, { zh: "", en: "" }, `faq[${index}].answer`, problems, LIMITS.answer) }];
  });
  const report = isObject(source.report) ? source.report : {};
  const days = Number.isInteger(report.days) && report.days >= 1 && report.days <= 31 ? report.days : (report.days !== undefined && problems.push("report.days"), 7);
  return { problems, settings: {
    employeeId, language,
    name: bilingual(source.name, { zh: "小帮手", en: "Helper" }, "name", problems, LIMITS.name),
    role: bilingual(source.role, { zh: "范本 AI 员工", en: "Sample AI employee" }, "role", problems, LIMITS.role),
    duties: bilingualList(source.duties, "duties", problems, LIMITS.line, LIMITS.duties),
    suggestions: bilingualList(source.suggestions, "suggestions", problems, LIMITS.keyword, LIMITS.suggestions),
    voice: {
      greeting: bilingual(voice.greeting, { zh: "你好！", en: "Hi!" }, "voice.greeting", problems, LIMITS.answer),
      signOff: bilingual(voice.signOff, { zh: "", en: "" }, "voice.signOff", problems, LIMITS.line),
      fallback: bilingual(voice.fallback, { zh: "这个问题我还没有答案。", en: "I don't have an answer for that yet." }, "voice.fallback", problems, LIMITS.answer),
    },
    faq,
    report: { days, title: bilingual(report.title, { zh: "预约报告", en: "Booking report" }, "report.title", problems, LIMITS.line),
      empty: bilingual(report.empty, { zh: "没有预约。", en: "No bookings." }, "report.empty", problems, LIMITS.line) },
  } };
}

const pickLanguage = (value, settings) => LANGUAGES.includes(value) ? value : settings.language;

/** What other extensions (the virtual office) may read: GET /api/extensions/<id>/profile. */
export function profile(settings) {
  return { mode: "NO_AI_SETTINGS_ONLY", employees: [{ id: settings.employeeId, displayName: settings.name, role: settings.role }] };
}

/** Page bootstrap: GET /api/extensions/<id>/ (both languages; the page picks one). */
export function intro(settings) {
  return { ...profile(settings), defaultLanguage: settings.language, name: settings.name, role: settings.role, duties: settings.duties,
    greeting: settings.voice.greeting, suggestions: settings.suggestions, aiUsed: false };
}

export class EmployeeInputError extends Error { constructor(code) { super(code); this.code = code; } }

function readBody(body, allowed) {
  if (!isObject(body) || Object.keys(body).some(key => !allowed.includes(key))) throw new EmployeeInputError("SAMPLE_EMPLOYEE_FIELDS_INVALID");
  return body;
}

/** POST /chat {message, language?}: the best-matching FAQ answer, or the fallback. Never calls AI. */
export function chat(settings, body) {
  const value = readBody(body, ["message", "language"]);
  if (typeof value.message !== "string" || !value.message.trim() || value.message.length > LIMITS.message) throw new EmployeeInputError("SAMPLE_EMPLOYEE_MESSAGE_INVALID");
  const lang = pickLanguage(value.language, settings);
  const text = value.message.toLowerCase();
  let best = null, score = 0;
  for (const item of settings.faq) {
    const hits = item.keywords.filter(word => text.includes(word)).length;
    if (hits > score) { best = item; score = hits; }
  }
  const answer = best?.answer[lang];
  const signOff = settings.voice.signOff[lang];
  return { reply: answer ? (signOff ? `${answer}\n\n${signOff}` : answer) : settings.voice.fallback[lang],
    matched: Boolean(answer), source: "SETTINGS", aiUsed: false, writePerformed: false };
}

/** POST /report {language?}: confirmed bookings in the next N days, grouped by day. No contact names or notes. */
export function bookingReport(settings, bookings, now, body = {}) {
  const value = readBody(body, ["language"]);
  const lang = pickLanguage(value.language, settings);
  const start = now.getTime(), end = start + settings.report.days * 86_400_000;
  const rows = (Array.isArray(bookings) ? bookings : []).filter(item => isObject(item) && item.status === "CONFIRMED").map(item => ({
    starts: new Date(item.startsAt), ends: new Date(item.endsAt), service: safe(String(item.serviceName ?? ""), LIMITS.line) ?? "—",
    timezone: typeof item.timezone === "string" && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(item.timezone) ? item.timezone : "UTC" }))
    .filter(item => !Number.isNaN(item.starts.getTime()) && item.starts.getTime() >= start && item.starts.getTime() < end)
    .sort((a, b) => a.starts - b.starts);
  const locale = lang === "en" ? "en-GB" : "zh-CN";
  const format = (date, timezone, options) => { try { return new Intl.DateTimeFormat(locale, { timeZone: timezone, ...options }).format(date); } catch { return date.toISOString(); } };
  const days = new Map();
  for (const row of rows) {
    const day = format(row.starts, row.timezone, { weekday: "short", month: "short", day: "numeric" });
    const time = `${format(row.starts, row.timezone, { hour: "2-digit", minute: "2-digit", hour12: false })}–${format(row.ends, row.timezone, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(`${time} · ${row.service}`);
  }
  const lines = rows.length ? [...days].flatMap(([day, items]) => [day, ...items.map(item => `  ${item}`)]) : [settings.report.empty[lang]];
  return { title: settings.report.title[lang], total: rows.length, days: [...days].map(([day, items]) => ({ day, items })),
    text: [settings.report.title[lang], ...lines].join("\n"), source: "BOOKINGS_READ_ONLY", aiUsed: false, writePerformed: false };
}
