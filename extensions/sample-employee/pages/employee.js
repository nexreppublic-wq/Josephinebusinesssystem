// Sample AI employee chat page. Writes every value with textContent only. POSTs carry the Cloud CSRF token
// from GET /api/cloud-license/session (the host checks Owner session, Origin and CSRF before the API runs).
const EXTENSION = "sample-employee"; // 复制成新员工时，改成新的文件夹名 / change to the new folder name when copying
const API = `/api/extensions/${EXTENSION}`;
const LANGUAGE_KEY = `${EXTENSION}-language`;
const TEXT = {
  zh: { language: "English", office: "虚拟办公室", duties: "我负责", send: "发送", report: "出预约报告", input: "输入问题", placeholder: "问我一个常见问题…",
    note: "这个范本员工按设定文件回答、只读预约资料，不调用 AI、不发消息、不建广告、不改资料。", failed: "暂时连不上（请确认已登录），请稍后再试。", working: "处理中…" },
  en: { language: "中文", office: "Virtual office", duties: "I handle", send: "Send", report: "Booking report", input: "Your question", placeholder: "Ask me a common question…",
    note: "This sample answers from its settings file and only reads bookings. It never calls AI, sends messages, creates ads or changes data.", failed: "Can't connect right now (are you signed in?). Please try again.", working: "Working…" },
};
const app = document.querySelector("[data-se-app]");
const q = name => app.querySelector(`[data-se-${name}]`);
let info = null, csrf = null, busy = false;
let language = (() => { try { const value = localStorage.getItem(LANGUAGE_KEY); return value === "en" || value === "zh" ? value : null; } catch { return null; } })();
const messages = [];

function el(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
const pick = value => value && typeof value === "object" ? value[language] ?? value.zh ?? "" : "";

async function token() {
  if (csrf) return csrf;
  const response = await fetch("/api/cloud-license/session", { cache: "no-store", credentials: "same-origin" });
  const value = response.ok ? await response.json() : null;
  if (typeof value?.csrf !== "string") throw new Error("SESSION_UNAVAILABLE");
  return (csrf = value.csrf);
}
async function post(path, body) {
  const send = async () => fetch(`${API}${path}`, { method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "content-type": "application/json", accept: "application/json", "x-csrf-token": await token() }, body: JSON.stringify(body) });
  let response = await send();
  if (response.status === 403) { csrf = null; response = await send(); }
  if (!response.ok) throw new Error(`HTTP_${response.status}`);
  return response.json();
}

function render() {
  const text = TEXT[language];
  document.documentElement.lang = language === "en" ? "en" : "zh";
  document.title = info ? `${pick(info.name)} · ${text.office}` : document.title;
  q("name").textContent = info ? pick(info.name) : "…";
  q("role").textContent = info ? pick(info.role) : "";
  q("language").textContent = text.language;
  q("office").textContent = text.office;
  q("note").textContent = text.note;
  q("duties-title").textContent = text.duties;
  q("duties").replaceChildren(...(info ? pick(info.duties) : []).map(item => el("li", null, item)));
  q("send").textContent = text.send;
  q("report").textContent = text.report;
  q("input-label").textContent = text.input;
  q("input").placeholder = text.placeholder;
  q("sugg").replaceChildren(...(info ? pick(info.suggestions) : []).map(item => {
    const button = el("button", "se-chip", item); button.type = "button";
    button.addEventListener("click", () => { void ask(item); }); return button;
  }));
  const list = q("msgs");
  list.replaceChildren(...(info ? [{ who: "ai", text: pick(info.greeting) }] : []).concat(messages).map(item => el("li", `se-msg se-${item.who}`, item.text)));
  list.scrollTop = list.scrollHeight;
  for (const control of [q("send"), q("report"), q("input")]) control.disabled = busy || !info;
}
function fail() { q("error").hidden = false; q("error").textContent = TEXT[language].failed; }

async function ask(message) {
  if (busy || !message.trim()) return;
  messages.push({ who: "me", text: message.trim() }); busy = true; render();
  try { const result = await post("/chat", { message: message.trim(), language }); messages.push({ who: "ai", text: String(result.reply ?? "") }); q("error").hidden = true; }
  catch { fail(); }
  finally { busy = false; render(); }
}
async function report() {
  if (busy) return;
  busy = true; render();
  try { const result = await post("/report", { language }); messages.push({ who: "ai", text: String(result.text ?? "") }); q("error").hidden = true; }
  catch { fail(); }
  finally { busy = false; render(); }
}

q("form").addEventListener("submit", event => { event.preventDefault(); const input = q("input"); const value = input.value; input.value = ""; void ask(value); });
q("report").addEventListener("click", () => { void report(); });
q("language").addEventListener("click", () => { language = language === "en" ? "zh" : "en"; try { localStorage.setItem(LANGUAGE_KEY, language); } catch { /* convenience only */ } render(); });

language ??= "zh";
render();
fetch(`${API}/`, { cache: "no-store", credentials: "same-origin", headers: { accept: "application/json" } })
  .then(response => { if (!response.ok) throw new Error(`HTTP_${response.status}`); return response.json(); })
  .then(value => { info = value; try { if (!localStorage.getItem(LANGUAGE_KEY) && (value.defaultLanguage === "en" || value.defaultLanguage === "zh")) language = value.defaultLanguage; } catch { /* ignore */ } render(); })
  .catch(fail);
