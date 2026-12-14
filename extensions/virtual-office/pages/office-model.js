// Pure logic for the virtual office (no DOM, no network). Node tests import this same file.
// 1) normalizeConfig: checks office-config.js; a wrong value falls back to a default and is listed in `warnings`.
// 2) buildOffice: builds the roster automatically from the dashboard's read-only data
//    (GET /api/home employees + GET /api/extensions employee ids + optional extension profiles),
//    then applies the settings (names, looks, rooms, seats). It never invents activity.

export const GRID = Object.freeze({ w: 14, h: 10 });
export const LIMITS = Object.freeze({ rooms: 8, people: 40, tasks: 6, name: 40, role: 60, task: 80, line: 120 });
const LANGUAGES = ["zh", "en"];
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const SLUG = /^[a-z][a-z0-9-]{0,47}$/;
const SIGN = /^[A-Za-z0-9 &·.-]{1,16}$/;
const KINDS = ["sales", "command", "brain", "marketing", "studio", "ads", "meeting", "lounge"];
const ACCESSORIES = ["headset", "tablet", "camera", "chart", "pen", "glasses", "none"];
const STATUSES = ["live", "standby", "planned"];
export const COMPANY_BRAIN_ID = "company-brain";

export const DEFAULT_THEME = Object.freeze({ void: "#120D09", stage: "#1A120C", ink: "#F7EFE4", muted: "#C2B3A0",
  amber: "#F5B547", gold: "#FFD447", holo: "#8FCFE6", violet: "#A98BFF", live: "#4ADE9A", standby: "#FFB86B", planned: "#A39886",
  floor: "#BFAE97", wall: "#968A7C", wood: "#B98556", walnut: "#5E3B26" });
const DEFAULT_BRAND = Object.freeze({ name: { zh: "我的 AI 总部", en: "My AI HQ" }, tagline: { zh: "一支不下班的 AI 团队", en: "An AI team that never clocks off" },
  kicker: { zh: "虚拟总部", en: "Virtual Headquarters" }, motto: { zh: "一个大脑 · 一支 AI 团队 · 由你掌控", en: "One brain · One AI team · You stay in control" } });
const DEFAULT_ROOM = Object.freeze({ id: "office", kind: "lounge", welcome: true, name: { zh: "办公室", en: "Office" }, sign: "OFFICE", color: "#3A3022",
  area: { x: 0, y: 0, w: GRID.w, h: GRID.h } });
// A fixed palette for people without their own look, chosen by a stable hash of the id.
const PALETTE = ["#FF7A45", "#2FB5C9", "#B36BE0", "#3CB371", "#FFC83D", "#E25C8B", "#5B8DEF", "#C77D4A", "#4C9F8F", "#E0A030"];
const SKINS = ["#F1C6A5", "#E8B996", "#D9A883", "#F6C9A8", "#C68E6A"];
const HAIRS = ["#2B211B", "#3B2A20", "#1E1E28", "#5A3A2A", "#6B3E26"];

// Fixed labels. Unknown system states never look "live".
const STATUS = Object.freeze({
  LIVE: { tone: "live", zh: "已上岗", en: "Live" },
  CONFIG_LIVE: { tone: "live", zh: "已上岗", en: "Live" },
  CONFIG_STANDBY: { tone: "standby", zh: "待命", en: "Standby" },
  CONFIG_PLANNED: { tone: "planned", zh: "规划中", en: "Planned" },
  EXTENSION_ACTIVE: { tone: "live", zh: "扩展已启用", en: "Extension active" },
  BRAIN_ACTIVE: { tone: "live", zh: "已启用 · 全员共用", en: "Active · shared by all" },
  BRAIN_WAITING: { tone: "standby", zh: "等待导入", en: "Waiting for import" },
  OPENAI_NOT_CONNECTED: { tone: "standby", zh: "OpenAI 未连接", en: "OpenAI not connected" },
  WAITING_FOR_COMPANY_BRAIN: { tone: "standby", zh: "等待 Company Brain", en: "Waiting for Company Brain" },
  NOT_CONFIGURED: { tone: "standby", zh: "未设定", en: "Not configured" },
  PENDING_MIGRATION: { tone: "standby", zh: "准备中", en: "Getting ready" },
  NOT_IN_SYSTEM: { tone: "planned", zh: "系统里还没有", en: "Not in this system yet" },
  UNKNOWN: { tone: "standby", zh: "状态不明", en: "Status unknown" },
});

const isObject = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const safeText = (value, limit) => typeof value === "string" && value.trim() && value.length <= limit
  && !/[<>]|javascript:|https?:\/\/|data:/i.test(value) ? value.trim() : null;
const hash = text => [...text].reduce((sum, character) => (sum * 31 + character.charCodeAt(0)) >>> 0, 7);

function bilingual(value, fallback, path, warnings, limit) {
  if (value === undefined) return fallback ? { ...fallback } : null;
  if (!isObject(value)) { warnings.push(path); return fallback ? { ...fallback } : null; }
  const result = {};
  for (const language of LANGUAGES) {
    const text = safeText(value[language], limit);
    if (!text && value[language] !== undefined) warnings.push(`${path}.${language}`);
    result[language] = text ?? fallback?.[language] ?? null;
  }
  if (!result.zh && !result.en) return fallback ? { ...fallback } : null;
  result.zh ??= result.en; result.en ??= result.zh;
  return result;
}

function bilingualList(value, path, warnings) {
  if (value === undefined) return { zh: [], en: [] };
  if (!isObject(value)) { warnings.push(path); return { zh: [], en: [] }; }
  const result = {};
  for (const language of LANGUAGES) {
    const list = value[language];
    if (list === undefined) { result[language] = []; continue; }
    if (!Array.isArray(list) || list.length > LIMITS.tasks) warnings.push(`${path}.${language}`);
    result[language] = (Array.isArray(list) ? list : []).slice(0, LIMITS.tasks).map(item => safeText(item, LIMITS.task)).filter(Boolean);
    if (Array.isArray(list) && result[language].length !== Math.min(list.length, LIMITS.tasks)) warnings.push(`${path}.${language}`);
  }
  if (!result.zh.length) result.zh = result.en; if (!result.en.length) result.en = result.zh;
  return result;
}

function colors(value, defaults, path, warnings) {
  const result = { ...defaults };
  if (value === undefined) return result;
  if (!isObject(value)) { warnings.push(path); return result; }
  for (const key of Object.keys(value)) {
    if (!(key in defaults)) { warnings.push(`${path}.${key}`); continue; }
    if (typeof value[key] === "string" && COLOR.test(value[key])) result[key] = value[key];
    else warnings.push(`${path}.${key}`);
  }
  return result;
}

const cell = (value, maximum) => Number.isInteger(value) && value >= 0 && value < maximum;

function normalizeRooms(list, warnings) {
  const rooms = [], used = new Set();
  if (list !== undefined && !Array.isArray(list)) warnings.push("rooms");
  const source = Array.isArray(list) ? list : [];
  if (source.length > LIMITS.rooms) warnings.push("rooms.limit");
  source.slice(0, LIMITS.rooms).forEach((item, index) => {
    const path = `rooms[${index}]`;
    if (!isObject(item) || typeof item.id !== "string" || !SLUG.test(item.id) || rooms.some(room => room.id === item.id)) { warnings.push(`${path}.id`); return; }
    const area = item.area;
    const valid = isObject(area) && cell(area.x, GRID.w) && cell(area.y, GRID.h) && Number.isInteger(area.w) && Number.isInteger(area.h)
      && area.w >= 2 && area.h >= 2 && area.x + area.w <= GRID.w && area.y + area.h <= GRID.h;
    if (!valid) { warnings.push(`${path}.area`); return; }
    const cells = [];
    for (let x = area.x; x < area.x + area.w; x++) for (let y = area.y; y < area.y + area.h; y++) cells.push(`${x},${y}`);
    if (cells.some(key => used.has(key))) { warnings.push(`${path}.area`); return; }
    cells.forEach(key => used.add(key));
    const kind = KINDS.includes(item.kind) ? item.kind : (item.kind !== undefined && warnings.push(`${path}.kind`), "lounge");
    const name = bilingual(item.name, { zh: item.id, en: item.id }, `${path}.name`, warnings, LIMITS.name);
    const sign = typeof item.sign === "string" && SIGN.test(item.sign) ? item.sign : (item.sign !== undefined && warnings.push(`${path}.sign`), name.en.toUpperCase().slice(0, 16));
    const color = typeof item.color === "string" && COLOR.test(item.color) ? item.color : (item.color !== undefined && warnings.push(`${path}.color`), "#3A3022");
    rooms.push({ id: item.id, kind, welcome: item.welcome === true, name, sign, color, area: { x: area.x, y: area.y, w: area.w, h: area.h } });
  });
  if (!rooms.length) rooms.push(structuredClone(DEFAULT_ROOM));
  if (!rooms.some(room => room.welcome)) rooms[rooms.length - 1].welcome = true;
  return rooms;
}

function normalizePeople(list, rooms, warnings) {
  const people = [], ids = new Set(), agents = new Set();
  if (list !== undefined && !Array.isArray(list)) warnings.push("people");
  const source = Array.isArray(list) ? list : [];
  if (source.length > LIMITS.people) warnings.push("people.limit");
  source.slice(0, LIMITS.people).forEach((item, index) => {
    const path = `people[${index}]`;
    if (!isObject(item) || typeof item.id !== "string" || !SLUG.test(item.id) || ids.has(item.id)) { warnings.push(`${path}.id`); return; }
    let agentId = null;
    if (item.agentId !== undefined) {
      if (typeof item.agentId === "string" && SLUG.test(item.agentId) && !agents.has(item.agentId)) agentId = item.agentId;
      else { warnings.push(`${path}.agentId`); return; }
    }
    ids.add(item.id); if (agentId) agents.add(agentId);
    const room = rooms.find(candidate => candidate.id === item.room)?.id ?? (item.room !== undefined && warnings.push(`${path}.room`), null);
    let seat = null;
    if (item.seat !== undefined) {
      const inside = isObject(item.seat) && cell(item.seat.x, GRID.w) && cell(item.seat.y, GRID.h)
        && rooms.some(candidate => candidate.id === room && item.seat.x >= candidate.area.x && item.seat.x < candidate.area.x + candidate.area.w
          && item.seat.y >= candidate.area.y && item.seat.y < candidate.area.y + candidate.area.h);
      if (inside) seat = { x: item.seat.x, y: item.seat.y }; else warnings.push(`${path}.seat`);
    }
    const status = STATUSES.includes(item.status) ? item.status : (item.status !== undefined && warnings.push(`${path}.status`), "standby");
    const character = isObject(item.character) || item.character === undefined
      ? colors(item.character && Object.fromEntries(Object.entries(item.character).filter(([key]) => key !== "accessory")),
        defaultLook(item.id), `${path}.character`, warnings)
      : (warnings.push(`${path}.character`), defaultLook(item.id));
    const accessory = isObject(item.character) ? item.character.accessory : undefined;
    character.accessory = ACCESSORIES.includes(accessory) ? accessory : (accessory !== undefined && warnings.push(`${path}.character.accessory`), "none");
    people.push({ id: item.id, agentId, human: item.human === true, room, seat, status,
      name: bilingual(item.name, null, `${path}.name`, warnings, LIMITS.name),
      role: bilingual(item.role, null, `${path}.role`, warnings, LIMITS.role),
      tasks: bilingualList(item.tasks, `${path}.tasks`, warnings),
      tool: bilingual(item.tool, null, `${path}.tool`, warnings, LIMITS.line),
      next: bilingual(item.next, null, `${path}.next`, warnings, LIMITS.line), character });
  });
  return people;
}

export function defaultLook(id) {
  const value = hash(String(id));
  return { body: PALETTE[value % PALETTE.length], skin: SKINS[(value >> 3) % SKINS.length], hair: HAIRS[(value >> 6) % HAIRS.length], accessory: "none" };
}

/** Checks the settings file. Never throws. */
export function normalizeConfig(raw) {
  const warnings = [];
  const source = isObject(raw) ? raw : (warnings.push("config"), {});
  if (source.version !== undefined && source.version !== 1) warnings.push("version");
  const language = LANGUAGES.includes(source.language) ? source.language : (source.language !== undefined && warnings.push("language"), "zh");
  const brandSource = isObject(source.brand) ? source.brand : (source.brand !== undefined && warnings.push("brand"), {});
  const brand = {};
  for (const [key, limit] of [["name", LIMITS.name], ["tagline", LIMITS.role], ["kicker", LIMITS.name], ["motto", LIMITS.line]]) {
    brand[key] = bilingual(brandSource[key], DEFAULT_BRAND[key], `brand.${key}`, warnings, limit);
  }
  const theme = colors(source.theme, DEFAULT_THEME, "theme", warnings);
  const rooms = normalizeRooms(source.rooms, warnings);
  const people = normalizePeople(source.people, rooms, warnings);
  return { config: { version: 1, language, brand, theme, rooms, people }, warnings };
}

export function statusLabel(key, language) {
  const entry = STATUS[key] ?? STATUS.UNKNOWN;
  return { key: STATUS[key] ? key : "UNKNOWN", tone: entry.tone, label: entry[language === "en" ? "en" : "zh"] };
}

const titleCase = id => id.split("-").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
const pick = (value, language) => value ? value[language] ?? value.zh ?? value.en ?? null : null;

/** Seat cells inside a room: inner cells first (spread out), the brain room keeps its center for the orb. */
function seatCells(room) {
  const { x, y, w, h } = room.area;
  const inner = [], edge = [];
  const reserved = room.kind === "brain" ? `${x + Math.floor(w / 2)},${y + Math.floor(h / 2)}` : null;
  for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) {
    const key = `${column},${row}`;
    if (key === reserved) continue;
    (column > x && column < x + w - 1 && row > y && row < y + h - 1 ? inner : edge).push({ x: column, y: row });
  }
  const spread = list => [...list.filter((_, index) => index % 2 === 0), ...list.filter((_, index) => index % 2 === 1)];
  return [...spread(inner), ...spread(edge)];
}

/**
 * data.home: GET /api/home (employees[], counts, recent[]) or null when it could not be read.
 * data.extensions: GET /api/extensions ({extensions:[{id, employees:[ids]}]}) or null on systems without it.
 * data.profiles: Map(extensionId -> {employees:[{id, displayName:{zh,en}|string, role}]}) from the optional
 *   GET /api/extensions/<id>/profile convention (the sample employee implements it).
 */
export function buildOffice(config, data, language) {
  const home = isObject(data?.home) ? data.home : null;
  const extensions = isObject(data?.extensions) && Array.isArray(data.extensions.extensions) ? data.extensions.extensions : null;
  const profiles = data?.profiles instanceof Map ? data.profiles : new Map();
  const systemRows = home && Array.isArray(home.employees) ? home.employees.filter(row => isObject(row) && typeof row.agentId === "string" && SLUG.test(row.agentId)) : [];
  const brainActive = systemRows.some(row => isObject(row.readiness) && row.readiness.companyBrain === "ACTIVE");
  const byAgent = new Map(config.people.filter(person => person.agentId).map(person => [person.agentId, person]));
  const roster = [], seen = new Set();
  const add = (style, base) => {
    if (seen.has(base.key)) return; seen.add(base.key);
    roster.push({ ...base, style });
  };
  for (const row of systemRows) {
    const known = STATUS[String(row.state)] && !String(row.state).startsWith("CONFIG_") ? String(row.state) : "UNKNOWN";
    add(byAgent.get(row.agentId) ?? null, { key: row.agentId, agentId: row.agentId, source: "system",
      systemName: safeText(row.displayName, LIMITS.name), status: known,
      tasks: Number.isFinite(Number(row.tasks)) ? Number(row.tasks) : null, outputs: Number.isFinite(Number(row.outputs)) ? Number(row.outputs) : null });
  }
  for (const extension of extensions ?? []) {
    if (!isObject(extension) || !Array.isArray(extension.employees)) continue;
    const profile = profiles.get(extension.id);
    for (const employeeId of extension.employees) {
      if (typeof employeeId !== "string" || !SLUG.test(employeeId)) continue;
      const described = isObject(profile) && Array.isArray(profile.employees) ? profile.employees.find(item => isObject(item) && item.id === employeeId) : null;
      const name = typeof described?.displayName === "string" ? { zh: described.displayName, en: described.displayName } : described?.displayName;
      add(byAgent.get(employeeId) ?? null, { key: employeeId, agentId: employeeId, source: "extension", extensionId: extension.id,
        systemName: pick(bilingual(name, null, "profile", [], LIMITS.name), language),
        systemRole: pick(bilingual(typeof described?.role === "string" ? { zh: described.role, en: described.role } : described?.role, null, "profile", [], LIMITS.role), language),
        status: "EXTENSION_ACTIVE", tasks: null, outputs: null });
    }
  }
  for (const person of config.people) {
    if (person.agentId === COMPANY_BRAIN_ID) {
      add(person, { key: person.id, agentId: COMPANY_BRAIN_ID, source: "brain", status: home ? (brainActive ? "BRAIN_ACTIVE" : "BRAIN_WAITING") : "UNKNOWN", tasks: null, outputs: null });
    } else if (person.agentId) {
      // Styled for an employee this system does not have (or could not be read): show it honestly.
      if (!seen.has(person.agentId)) add(person, { key: person.agentId, agentId: person.agentId, source: "missing",
        status: home && extensions ? "NOT_IN_SYSTEM" : "UNKNOWN", tasks: null, outputs: null });
    } else {
      add(person, { key: person.id, agentId: null, source: "settings", status: `CONFIG_${person.status.toUpperCase()}`, tasks: null, outputs: null });
    }
  }

  // Rooms and seats.
  const welcome = config.rooms.find(room => room.welcome) ?? config.rooms[0];
  const taken = new Set(), people = [];
  const free = room => seatCells(room).find(seat => !taken.has(`${seat.x},${seat.y}`));
  const ordered = [...roster.filter(entry => entry.style?.seat), ...roster.filter(entry => !entry.style?.seat)];
  for (const entry of ordered) {
    const style = entry.style;
    let room = config.rooms.find(candidate => candidate.id === style?.room) ?? welcome;
    let seat = style?.seat && !taken.has(`${style.seat.x},${style.seat.y}`) ? style.seat : free(room);
    if (!seat) for (const candidate of config.rooms) { seat = free(candidate); if (seat) { room = candidate; break; } }
    if (!seat) continue; // more people than floor cells: the list below still shows everyone
    taken.add(`${seat.x},${seat.y}`);
    const name = pick(style?.name, language) ?? entry.systemName ?? titleCase(entry.key);
    people.push({ id: entry.key, agentId: entry.agentId, source: entry.source, human: style?.human === true, room: room.id, seat,
      name, role: pick(style?.role, language) ?? entry.systemRole ?? "", tasks: style ? style.tasks[language] : [],
      tool: pick(style?.tool, language), next: pick(style?.next, language), character: style?.character ?? defaultLook(entry.key),
      status: statusLabel(entry.status, language), taskCount: entry.tasks, outputCount: entry.outputs });
  }
  // Keep roster order (system, extensions, then settings extras) after seats were handed out.
  const order = new Map(roster.map((entry, index) => [entry.key, index]));
  people.sort((a, b) => order.get(a.id) - order.get(b.id));
  // Room order follows the settings; a room lead is the first person of the roster in it.
  const rooms = config.rooms.map(room => ({ ...room, label: room.name[language], members: people.filter(person => person.room === room.id) }));
  const ai = people.filter(person => !person.human);
  const counts = home && isObject(home.counts) ? home.counts : null;
  return {
    rooms, people,
    stats: { ai: ai.length, live: ai.filter(person => person.status.tone === "live").length,
      standby: ai.filter(person => person.status.tone === "standby").length, planned: ai.filter(person => person.status.tone === "planned").length,
      openTasks: counts && Number.isFinite(Number(counts.openTasks)) ? Number(counts.openTasks) : null,
      pendingApprovals: counts && Number.isFinite(Number(counts.pendingApprovals)) ? Number(counts.pendingApprovals) : null },
    recent: recentActivity(home, people, language),
  };
}

const WORDS = Object.freeze({ task: "任务", tasks: "任务", approval: "审批", campaign: "活动", output: "成果", agent: "员工", run: "运行", brain: "大脑", company: "公司", workflow: "流程", message: "讯息", booking: "预约", stage: "阶段", revision: "修改" });
const EVENT = Object.freeze({ zh: { created: "建立", completed: "完成", approved: "批准", rejected: "退回", started: "开始", failed: "失败", requested: "提出", updated: "更新" },
  en: { created: "created", completed: "completed", approved: "approved", rejected: "rejected", started: "started", failed: "failed", requested: "requested", updated: "updated" } });

/** Real recent dashboard events (GET /api/home recent[]), never simulated. */
export function recentActivity(home, people, language) {
  const rows = home && Array.isArray(home.recent) ? home.recent.slice(0, 8) : [];
  const names = new Map(people.filter(person => person.agentId).map(person => [person.agentId, person.name]));
  return rows.filter(isObject).map(row => {
    const type = typeof row.eventType === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(row.eventType) ? row.eventType : "EVENT";
    const words = type.toLowerCase().split(/[_.:-]+/).filter(Boolean);
    const verb = words.find(word => EVENT[language === "en" ? "en" : "zh"][word]);
    const subject = words.filter(word => word !== verb).join(" ");
    const subjectText = language === "en" ? subject : words.filter(word => word !== verb).map(word => WORDS[word] ?? word).join("");
    const what = verb ? (language === "en" ? `${subjectText} ${EVENT.en[verb]}` : `${subjectText}${EVENT.zh[verb]}`).trim() : (language === "en" ? words.join(" ") : words.map(word => WORDS[word] ?? word).join(""));
    // PostgreSQL text timestamps look like "2026-11-06 09:30:00.123+00"; JavaScript needs "T" and "+00:00".
    const when = typeof row.occurredAt === "string" ? new Date(row.occurredAt.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00")) : null;
    return { time: when && !Number.isNaN(when.getTime()) ? when : null, who: names.get(row.agentId) ?? safeText(row.agentName, LIMITS.name) ?? (language === "en" ? "System" : "系统"),
      what, campaign: safeText(row.campaignName, LIMITS.line) };
  });
}

export const TEXT = Object.freeze({
  zh: { language: "English", refresh: "刷新", overview: "全景", rotateLeft: "向左转", rotateRight: "向右转", zoomIn: "放大", zoomOut: "缩小",
    reset: "回到全景", dashboard: "公司仪表板", ai: "AI 员工", live: "已上岗", standby: "待命", planned: "规划中", openTasks: "进行中任务",
    approvals: "待审批", activity: "最近动态", noActivity: "还没有动态。", team: "团队", teamHint: "点任何一位员工，看他负责什么。",
    readOnly: "只读显示：这里不会改动任何资料。", failed: "暂时读不到员工状态（请确认已登录），稍后会自动重试。",
    warnings: "设定文件有几项填错了，已改用默认值：", updated: "更新于", loading: "读取中…", hint: "拖动转动视角 · 点员工看详情",
    department: "部门", responsible: "负责", tool: "工具", next: "下一步", status: "状态", close: "关闭", counts: "任务 {t} · 成果 {o}",
    lead: "主管", noMembers: "这里还没有人。", emptyTasks: "还没写负责事项（在设定文件 people 里加）。", extension: "来自扩展" },
  en: { language: "中文", refresh: "Refresh", overview: "Overview", rotateLeft: "Turn left", rotateRight: "Turn right", zoomIn: "Zoom in", zoomOut: "Zoom out",
    reset: "Back to overview", dashboard: "Company dashboard", ai: "AI employees", live: "Live", standby: "Standby", planned: "Planned", openTasks: "Open tasks",
    approvals: "Pending approvals", activity: "Recent activity", noActivity: "No activity yet.", team: "The team", teamHint: "Tap anyone to see what they handle.",
    readOnly: "Read-only view: nothing here changes any data.", failed: "Employee status is unavailable right now (are you signed in?). Retrying automatically.",
    warnings: "Some settings were invalid and use defaults:", updated: "Updated", loading: "Loading…", hint: "Drag to turn · Tap someone for details",
    department: "Department", responsible: "Responsible for", tool: "Tools", next: "Next", status: "Status", close: "Close", counts: "Tasks {t} · Outputs {o}",
    lead: "Lead", noMembers: "Nobody here yet.", emptyTasks: "No duties written yet (add them under people in the settings).", extension: "From an extension" },
});
