// Virtual office page (CSS 3D, no library). Read-only: it only sends GET requests to the dashboard's own APIs
// and writes every value with textContent, so settings, names or activity can never inject markup.
import settings from "/extensions/virtual-office/office-config.js";
import { GRID, TEXT, buildOffice, normalizeConfig } from "/extensions/virtual-office/office-model.js";

const REFRESH_MS = 30_000;
const LANGUAGE_KEY = "virtual-office-language";
const { config, warnings } = normalizeConfig(settings);
const app = document.querySelector("[data-vo-app]");
const q = name => app.querySelector(`[data-vo-${name}]`);
const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

let language = (() => { try { const value = localStorage.getItem(LANGUAGE_KEY); return value === "en" || value === "zh" ? value : config.language; } catch { return config.language; } })();
let data = { home: null, extensions: null, profiles: new Map(), at: null, failed: false };
let office = buildOffice(config, data, language);
const view = { yaw: -38, pitch: 56, zoom: 1, focus: null };
let lastFocus = null, openId = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
const t = key => TEXT[language][key];

/* ---------- theme ---------- */
for (const [key, value] of Object.entries(config.theme)) document.documentElement.style.setProperty(`--vo-${key}`, value);

/* ---------- 3D building blocks ---------- */
const cellVar = value => `calc(var(--c) * ${value})`;
function at(node, x, y) { node.style.left = cellVar(x); node.style.top = cellVar(y); return node; }
/** A box standing on the floor: (x, y) is its floor corner in cells, w × d footprint, h height (cells). */
function box(className, x, y, w, d, h, color) {
  const root = at(el("div", `vo-box ${className}`), x, y);
  root.style.width = cellVar(w); root.style.height = cellVar(d);
  root.style.setProperty("--h", cellVar(h)); root.style.setProperty("--box", color);
  for (const face of ["top", "front", "back", "left", "right"]) root.append(el("span", `vo-face vo-${face}`));
  return root;
}
/** An upright card that always faces the viewer; (x, y) is its foot point in cells, z its lift in cells. */
function billboard(className, x, y, z = 0) {
  const node = at(el("div", `vo-bb ${className}`), x, y);
  node.style.setProperty("--z", cellVar(z));
  return node;
}
function wall(className, x, y, length, height, vertical) {
  const node = at(el("div", `vo-wall ${className} ${vertical ? "vo-wall-v" : "vo-wall-h"}`), x, y);
  node.style.setProperty("--len", cellVar(length)); node.style.setProperty("--wh", cellVar(height));
  return node;
}

function figure(character, tone) {
  const person = el("span", `vo-fig vo-tone-${tone}`);
  person.style.setProperty("--body", character.body); person.style.setProperty("--skin", character.skin); person.style.setProperty("--hair", character.hair);
  person.append(el("span", "vo-fig-hair"), el("span", "vo-fig-head"), el("span", "vo-fig-body"), el("span", `vo-acc vo-acc-${character.accessory}`));
  return person;
}
function avatar(person, size) {
  const node = el("span", `vo-av vo-av-${size} vo-ring-${person.status.tone}`);
  node.append(figure(person.character, person.status.tone));
  return node;
}

function decor(room) {
  const { x, y, w, h } = room.area, cx = x + w / 2, cy = y + h / 2, nodes = [];
  const add = node => { nodes.push(node); return node; };
  switch (room.kind) {
    case "brain": {
      const orb = add(billboard("vo-orb", cx, cy, .25));
      orb.append(el("span", "vo-orb-halo"), el("span", "vo-orb-ring vo-r1"), el("span", "vo-orb-ring vo-r2"), el("span", "vo-orb-ball"));
      add(box("vo-plinth", cx - .45, cy - .45, .9, .9, .25, "#2B2340"));
      for (let index = 0; index < Math.min(3, w - 1); index++) add(box("vo-rack", x + .3 + index * 1.1, y + .15, .7, .45, 1.15, "#14161E"));
      break;
    }
    case "ads": add(billboard("vo-screen vo-screen-chart", cx, y + .35, .15)); break;
    case "command": add(billboard("vo-screen vo-screen-wide", cx, y + .35, .15)); add(box("vo-table", cx - .9, cy - .1, 1.8, .9, .32, "#5E3B26")); break;
    case "marketing": add(billboard("vo-board", cx, y + .3, .1)); break;
    case "studio": add(billboard("vo-ringlight", x + w - .9, y + .6, 0)); add(billboard("vo-softbox", x + .9, y + .6, 0)); break;
    case "sales": add(box("vo-counter", x + .4, y + h - 1.05, w - .8, .55, .45, "#7A4A2A")); add(billboard("vo-neon", cx, y + h - .55, .45)); break;
    case "meeting": add(box("vo-table", cx - 1, cy - .5, 2, 1, .32, "#7A4A2A")); break;
    default: {
      add(box("vo-sofa", x + .3, y + h - 1, Math.min(2, w - .6), .6, .35, "#8C4A3A"));
      const carousel = add(billboard("vo-carousel", x + w - 1, y + 1.1, 0));
      carousel.append(el("span", "vo-carousel-top"), el("span", "vo-carousel-pole"), el("span", "vo-carousel-disk"));
    }
  }
  add(billboard("vo-plant", x + w - .35, y + h - .35, 0));
  return nodes;
}

function buildWorld() {
  const world = q("world");
  world.replaceChildren();
  const floor = el("div", "vo-floor");
  floor.style.width = cellVar(GRID.w); floor.style.height = cellVar(GRID.h);
  for (const face of ["front", "right"]) floor.append(el("span", `vo-slab vo-slab-${face}`));
  // Outer back walls with a string of lights (the amusement-park touch).
  const backWall = wall("vo-outer", 0, 0, GRID.w, 1.25, false), bulbs = el("div", "vo-bulbs");
  for (let index = 0; index < 18; index++) bulbs.append(el("span", `vo-bulb vo-b${index % 3}`));
  backWall.append(bulbs);
  floor.append(backWall, wall("vo-outer", 0, 0, GRID.h, 1.25, true));
  for (const room of office.rooms) {
    const { x, y, w, h } = room.area;
    const rug = at(el("div", `vo-room vo-kind-${room.kind}`), x, y);
    rug.style.width = cellVar(w); rug.style.height = cellVar(h); rug.style.setProperty("--room", room.color);
    rug.dataset.room = room.id;
    floor.append(rug);
    if (y > 0) floor.append(wall("vo-partition", x, y, w, .32, false));
    if (x > 0) floor.append(wall("vo-partition", x, y, h, .32, true));
    const sign = billboard("vo-sign", x + w / 2, y + .08, y === 0 ? .62 : .32);
    sign.append(el("b", null, room.sign), el("small", null, room.label));
    floor.append(sign, ...decor(room));
  }
  for (const person of office.people) {
    floor.append(box("vo-desk", person.seat.x + .14, person.seat.y + .48, .72, .4, .3, config.theme.wood));
    const standing = billboard("vo-person", person.seat.x + .5, person.seat.y + .42, 0);
    const button = el("button", "vo-person-btn");
    button.type = "button"; button.tabIndex = -1; button.dataset.person = person.id;
    button.setAttribute("aria-hidden", "true");
    const tag = el("span", `vo-nt vo-tone-${person.status.tone}${person.source === "extension" ? " vo-ext" : ""}`);
    tag.append(el("span", `vo-st ${person.status.tone}`), el("b", null, person.name));
    button.append(tag, figure(person.character, person.status.tone));
    standing.append(button);
    floor.append(standing);
  }
  world.append(floor);
  applyView();
}

function applyView() {
  const world = q("world");
  let tx = 0, ty = 0;
  const room = office.rooms.find(candidate => candidate.id === view.focus);
  if (room) { tx = GRID.w / 2 - (room.area.x + room.area.w / 2); ty = GRID.h / 2 - (room.area.y + room.area.h / 2); }
  world.style.setProperty("--yaw", `${view.yaw}deg`); world.style.setProperty("--pitch", `${view.pitch}deg`);
  world.style.setProperty("--zoom", String(view.zoom)); world.style.setProperty("--tx", cellVar(tx)); world.style.setProperty("--ty", cellVar(ty));
  for (const button of q("rooms").querySelectorAll("button")) button.setAttribute("aria-pressed", String((button.dataset.room || null) === view.focus));
}

/* ---------- panels ---------- */
function renderText() {
  document.documentElement.lang = language === "en" ? "en" : "zh";
  document.title = `${config.brand.name[language]} · ${language === "en" ? "Virtual Office" : "虚拟办公室"}`;
  for (const node of app.querySelectorAll("[data-vo-t]")) node.textContent = t(node.dataset.voT);
  q("brand").textContent = config.brand.name[language];
  q("initial").textContent = Array.from(config.brand.name[language])[0] ?? "";
  q("kicker").textContent = config.brand.kicker[language];
  q("hero-kicker").textContent = config.brand.kicker[language];
  q("hero-name").textContent = config.brand.name[language];
  q("hero-tagline").textContent = config.brand.tagline[language];
  q("hero-motto").textContent = config.brand.motto[language];
  q("language").textContent = t("language");
  q("chip-live-label").textContent = t("live");
  q("chip-ai-label").textContent = t("ai");
  for (const [tool, key] of [["left", "rotateLeft"], ["right", "rotateRight"], ["in", "zoomIn"], ["out", "zoomOut"], ["reset", "reset"]]) {
    const button = app.querySelector(`[data-vo-tool="${tool}"]`); button.setAttribute("aria-label", t(key)); button.title = t(key);
  }
  q("dr-close").setAttribute("aria-label", t("close"));
  const warning = q("warnings");
  warning.hidden = warnings.length === 0;
  warning.textContent = warnings.length ? `${t("warnings")} ${warnings.join(", ")}` : "";
  q("error").hidden = !data.failed;
  q("error").textContent = data.failed ? t("failed") : "";
  q("updated").textContent = data.at ? `${t("updated")} ${data.at.toLocaleTimeString(language === "en" ? "en" : "zh-CN", { hour: "2-digit", minute: "2-digit" })}` : t("loading");
}

function renderRooms() {
  const nav = q("rooms");
  nav.replaceChildren();
  const make = (id, label) => {
    const button = el("button", null, label); button.type = "button"; button.dataset.room = id ?? "";
    button.addEventListener("click", () => { view.focus = id; view.zoom = id ? 1.55 : 1; applyView(); });
    nav.append(button);
  };
  make(null, t("overview"));
  for (const room of office.rooms) make(room.id, room.label);
}

function renderHud() {
  const stats = q("stats");
  stats.replaceChildren();
  for (const [label, value] of [[t("ai"), office.stats.ai], [t("live"), office.stats.live], [t("openTasks"), office.stats.openTasks], [t("approvals"), office.stats.pendingApprovals]]) {
    const cell = el("div"); cell.append(el("small", null, label), el("b", null, value === null ? "–" : String(value))); stats.append(cell);
  }
  q("chip-live").textContent = String(office.stats.live);
  q("chip-ai").textContent = String(office.stats.ai);
  const list = q("alist");
  list.replaceChildren();
  for (const person of office.people) {
    const item = el("li"), button = el("button");
    button.type = "button"; button.dataset.person = person.id;
    button.append(el("span", `vo-st ${person.status.tone}`), el("b", null, person.name), el("small", null, person.role), el("i", null, person.status.label));
    item.append(button); list.append(item);
  }
  const feed = q("feed");
  feed.replaceChildren();
  if (!office.recent.length) feed.append(el("li", "vo-dim", t("noActivity")));
  for (const entry of office.recent) {
    const item = el("li");
    const time = el("time", null, entry.time ? entry.time.toLocaleTimeString(language === "en" ? "en" : "zh-CN", { hour: "2-digit", minute: "2-digit" }) : "—");
    item.append(time, el("b", null, entry.who), el("span", null, entry.campaign ? `${entry.what} · ${entry.campaign}` : entry.what));
    feed.append(item);
  }
}

function renderTeam() {
  const grid = q("grid");
  grid.replaceChildren();
  for (const room of office.rooms) {
    const card = el("article", "vo-dept vo-glass");
    const head = el("div", "vo-d-top"), title = el("h3", null, room.label);
    title.append(el("span", null, room.sign));
    head.append(title);
    card.append(head);
    const [lead, ...mates] = room.members;
    if (!lead) { card.append(el("p", "vo-muted", t("noMembers"))); grid.append(card); continue; }
    const leadButton = el("button", "vo-lead"); leadButton.type = "button"; leadButton.dataset.person = lead.id;
    const who = el("span", "vo-who");
    const status = el("span", "vo-s"); status.append(el("span", `vo-st ${lead.status.tone}`), document.createTextNode(lead.status.label));
    who.append(el("b", null, lead.name), el("small", null, lead.role), status);
    leadButton.append(avatar(lead, "l"), who);
    card.append(leadButton);
    if (lead.tasks.length) { const checks = el("ul", "vo-checks"); for (const task of lead.tasks.slice(0, 3)) checks.append(el("li", null, task)); card.append(checks); }
    if (mates.length) {
      const team = el("div", "vo-team");
      for (const mate of mates) {
        const button = el("button", "vo-mate"); button.type = "button"; button.dataset.person = mate.id;
        const label = el("span"); label.append(el("span", `vo-st ${mate.status.tone}`), document.createTextNode(mate.name));
        button.append(avatar(mate, "s"), label); team.append(button);
      }
      card.append(team);
    }
    grid.append(card);
  }
}

/* ---------- drawer ---------- */
function openPerson(id, opener) {
  const person = office.people.find(candidate => candidate.id === id);
  if (!person) return;
  openId = id; lastFocus = opener ?? document.activeElement;
  const room = office.rooms.find(candidate => candidate.id === person.room);
  q("dr-av").replaceChildren(avatar(person, "xl"));
  q("dr-name").textContent = person.name;
  q("dr-role").textContent = person.role;
  q("dr-st").className = `vo-st ${person.status.tone}`;
  q("dr-stat").textContent = person.taskCount === null ? person.status.label
    : `${person.status.label} · ${t("counts").replace("{t}", String(person.taskCount)).replace("{o}", String(person.outputCount ?? 0))}`;
  q("dr-dept").textContent = room ? `${room.label} · ${room.sign}` : "—";
  const tasks = q("dr-tasks");
  tasks.replaceChildren(...(person.tasks.length ? person.tasks : [t("emptyTasks")]).map(task => el("li", null, task)));
  q("dr-tool-sec").hidden = !person.tool; q("dr-tool").textContent = person.tool ?? "";
  q("dr-next-sec").hidden = !person.next; q("dr-next").textContent = person.next ?? "";
  q("dr-note").textContent = person.source === "extension" ? t("extension") : "";
  q("drawer").hidden = false; q("scrim").hidden = false;
  q("dr-close").focus();
}
function closeDrawer() {
  q("drawer").hidden = true; q("scrim").hidden = true; openId = null;
  if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
}
app.addEventListener("click", event => {
  const target = event.target instanceof Element ? event.target.closest("[data-person]") : null;
  if (target && !dragMoved) openPerson(target.dataset.person, target);
});
q("dr-close").addEventListener("click", closeDrawer);
q("scrim").addEventListener("click", closeDrawer);
document.addEventListener("keydown", event => { if (event.key === "Escape" && openId) closeDrawer(); });

/* ---------- camera controls ---------- */
let drag = null, dragMoved = false;
const viewport = q("vp");
viewport.addEventListener("pointerdown", event => {
  if (event.target instanceof Element && event.target.closest("button, nav, aside, header")) return;
  drag = { x: event.clientX, y: event.clientY, yaw: view.yaw, pitch: view.pitch }; dragMoved = false;
});
window.addEventListener("pointermove", event => {
  if (!drag) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 6) dragMoved = true;
  view.yaw = drag.yaw + dx * .35; view.pitch = Math.max(38, Math.min(68, drag.pitch - dy * .2));
  applyView();
});
window.addEventListener("pointerup", () => { drag = null; setTimeout(() => { dragMoved = false; }, 0); });
const tools = { left: () => { view.yaw -= 45; }, right: () => { view.yaw += 45; }, in: () => { view.zoom = Math.min(2.4, view.zoom + .2); },
  out: () => { view.zoom = Math.max(.6, view.zoom - .2); }, reset: () => { view.yaw = -38; view.pitch = 56; view.zoom = 1; view.focus = null; } };
for (const [name, action] of Object.entries(tools)) app.querySelector(`[data-vo-tool="${name}"]`).addEventListener("click", () => { action(); applyView(); });
viewport.addEventListener("wheel", event => { if (!event.ctrlKey) return; event.preventDefault(); view.zoom = Math.max(.6, Math.min(2.4, view.zoom - event.deltaY * .002)); applyView(); }, { passive: false });

q("language").addEventListener("click", () => {
  language = language === "en" ? "zh" : "en";
  try { localStorage.setItem(LANGUAGE_KEY, language); } catch { /* per-viewer convenience only */ }
  renderAll();
});

/* ---------- data ---------- */
async function getJson(path) {
  const response = await fetch(path, { method: "GET", credentials: "same-origin", headers: { accept: "application/json" }, cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP_${response.status}`);
  return response.json();
}
let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const [home, extensions] = await Promise.all([getJson("/api/home"), getJson("/api/extensions").catch(() => null)]);
    // Optional convention: an extension that answers GET /api/extensions/<id>/profile names its employees.
    const profiles = new Map();
    const withEmployees = (extensions?.extensions ?? []).filter(entry => entry && typeof entry.id === "string" && Array.isArray(entry.employees) && entry.employees.length);
    await Promise.all(withEmployees.slice(0, 16).map(entry => getJson(`/api/extensions/${encodeURIComponent(entry.id)}/profile`)
      .then(profile => profiles.set(entry.id, profile)).catch(() => undefined)));
    data = { home, extensions, profiles, at: new Date(), failed: false };
  } catch {
    data = { ...data, failed: true };
  } finally {
    refreshing = false;
    renderAll();
  }
}

function tickClock() { q("clock").textContent = new Date().toLocaleTimeString(language === "en" ? "en" : "zh-CN", { hour: "2-digit", minute: "2-digit" }); }
function renderAll() {
  office = buildOffice(config, data, language);
  renderText(); renderRooms(); buildWorld(); renderHud(); renderTeam(); tickClock();
  if (openId) openPerson(openId, lastFocus);
}

if (reduceMotion) document.documentElement.classList.add("vo-reduced");
renderAll();
void refresh();
setInterval(() => { tickClock(); }, 30_000);
setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, REFRESH_MS);
