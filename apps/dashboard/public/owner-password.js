// Settings: change the Owner password. The Cloud gateway checks Host, Origin, the CSRF token, the Owner session
// and the current password. After a change every Owner session ends, this device included, so the page signs in again.
// If the server cannot confirm the change was saved, it signs every device out and stops (fixed text below).
// Only fixed text is placed in markup; server codes are shown with textContent.

const text = {
  zh: {
    jump: "修改密码",
    title: "修改 Owner 密码",
    intro: "要输入目前的密码，再输入两次新密码。改完后，所有装置都会登出，要用新密码重新登入。",
    current: "目前密码",
    next: "新密码",
    confirmation: "再输入一次新密码",
    rules: "规则：16 到 128 个字元；不能和目前密码相同；不能包含帐号名称；至少要有 5 种不同的字元。建议用一句容易记、别人猜不到的长句子。",
    submit: "修改密码",
    busy: "处理中…",
    done: "密码已修改。所有装置都已登出，请用新密码重新登入。",
    unsupported: "这个系统的 Owner 密码是用 Railway 变数设定的，不能在这里修改。需要改密码时请联络老师。",
    localOnly: "修改密码只在云端版本提供。",
    errors: {
      OWNER_CURRENT_PASSWORD_INVALID: "目前密码不正确，密码没有修改。",
      OWNER_NEW_PASSWORD_LENGTH_INVALID: "新密码要 16 到 128 个字元。",
      OWNER_NEW_PASSWORD_CONFIRMATION_MISMATCH: "两次输入的新密码不一样。",
      OWNER_NEW_PASSWORD_SAME_AS_CURRENT: "新密码不能和目前密码相同。",
      OWNER_NEW_PASSWORD_CONTAINS_USERNAME: "新密码不能包含帐号名称。",
      OWNER_NEW_PASSWORD_TOO_SIMPLE: "新密码太简单：至少要有 5 种不同的字元。",
      OWNER_PASSWORD_CHANGE_LIMIT_WAIT: "错误次数太多，请 15 分钟后再试。",
      CLOUD_RATE_LIMIT_WAIT: "尝试次数太多，请 15 分钟后再试。",
      OWNER_PASSWORD_CHANGE_IN_PROGRESS: "另一个修改正在进行，请稍后再试。",
      OWNER_PASSWORD_CHANGE_NOT_SUPPORTED: "这个系统的 Owner 密码是用 Railway 变数设定的，不能在这里修改。",
      OWNER_PASSWORD_CHANGE_RECOVERY_REQUIRED: "密码资料需要复原，密码可能没有修改。请先不要重新部署，联络老师。",
      OWNER_PASSWORD_CHANGE_NOT_COMMITTED: "密码没有修改，请重新整理后再试。",
      OWNER_RECORD_CHANGED_DURING_PASSWORD_CHANGE: "帐号资料刚被改过，密码没有修改。请重新整理后再试。",
      OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN: "系统无法确认新密码已经安全保存。为了安全，所有装置都已登出，服务已经停止。请不要 Restart、不要重新部署、不要删除 Volume；记下时间和这个固定错误码，联络老师：OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN",
      OWNER_CREDENTIAL_RESTART_REQUIRED: "为了安全，现在不能登入，服务正在停止。请不要 Restart 或重新部署；记下时间和这个固定错误码，联络老师：OWNER_CREDENTIAL_RESTART_REQUIRED",
      OWNER_CREDENTIAL_BINDING_MISMATCH: "帐号资料不一致，密码没有修改。请联络老师。",
      CLOUD_CSRF_REJECTED: "页面已过期，请重新整理后再试。",
      CLOUD_ORIGIN_REJECTED: "请从你自己的系统网址打开这一页再试。",
      SIGN_IN_REQUIRED: "登入已过期，请重新登入后再试。",
    },
    fallback: "密码没有修改。固定错误码：",
  },
  en: {
    jump: "Change password",
    title: "Change the Owner password",
    intro: "Enter your current password, then the new password twice. Afterwards every device is signed out and you sign in again with the new password.",
    current: "Current password",
    next: "New password",
    confirmation: "New password again",
    rules: "Rules: 16 to 128 characters; not the same as the current password; must not contain the username; at least 5 different characters. A long sentence that is easy for you to remember works well.",
    submit: "Change password",
    busy: "Working…",
    done: "Password changed. Every device has been signed out; sign in again with the new password.",
    unsupported: "This system's Owner password is set by Railway variables and cannot be changed here. Contact your instructor to change it.",
    localOnly: "Changing the password is only available in the Cloud version.",
    errors: {
      OWNER_CURRENT_PASSWORD_INVALID: "The current password is not correct. The password was not changed.",
      OWNER_NEW_PASSWORD_LENGTH_INVALID: "The new password must be 16 to 128 characters.",
      OWNER_NEW_PASSWORD_CONFIRMATION_MISMATCH: "The two new passwords do not match.",
      OWNER_NEW_PASSWORD_SAME_AS_CURRENT: "The new password must differ from the current password.",
      OWNER_NEW_PASSWORD_CONTAINS_USERNAME: "The new password must not contain the username.",
      OWNER_NEW_PASSWORD_TOO_SIMPLE: "The new password is too simple: use at least 5 different characters.",
      OWNER_PASSWORD_CHANGE_LIMIT_WAIT: "Too many wrong attempts. Try again in 15 minutes.",
      CLOUD_RATE_LIMIT_WAIT: "Too many attempts. Try again in 15 minutes.",
      OWNER_PASSWORD_CHANGE_IN_PROGRESS: "Another change is in progress. Try again shortly.",
      OWNER_PASSWORD_CHANGE_NOT_SUPPORTED: "This system's Owner password is set by Railway variables and cannot be changed here.",
      OWNER_PASSWORD_CHANGE_RECOVERY_REQUIRED: "The password record needs recovery and may not have changed. Do not redeploy; contact your instructor.",
      OWNER_PASSWORD_CHANGE_NOT_COMMITTED: "The password was not changed. Reload and try again.",
      OWNER_RECORD_CHANGED_DURING_PASSWORD_CHANGE: "The account record just changed; the password was not changed. Reload and try again.",
      OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN: "The system could not confirm that the new password was saved safely. For safety every device has been signed out and the service has stopped. Do not Restart, redeploy or delete the Volume; note the time and this fixed code, and contact your instructor: OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN",
      OWNER_CREDENTIAL_RESTART_REQUIRED: "For safety, sign-in is closed and the service is stopping. Do not Restart or redeploy; note the time and this fixed code, and contact your instructor: OWNER_CREDENTIAL_RESTART_REQUIRED",
      OWNER_CREDENTIAL_BINDING_MISMATCH: "The account record does not match; the password was not changed. Contact your instructor.",
      CLOUD_CSRF_REJECTED: "This page has expired. Reload and try again.",
      CLOUD_ORIGIN_REJECTED: "Open this page from your own system address and try again.",
      SIGN_IN_REQUIRED: "Your sign-in has expired. Sign in again and retry.",
    },
    fallback: "The password was not changed. Fixed code: ",
  },
};

const strings = language => text[language === "en" ? "en" : "zh"];

export function ownerPasswordCodes() { return Object.keys(text.zh.errors); }

export function ownerPasswordMessage(code, language = "zh") {
  const L = strings(language);
  return Object.hasOwn(L.errors, code) ? L.errors[code] : L.fallback + (/^[A-Z][A-Z0-9_]{0,79}$/.test(String(code)) ? code : "UNKNOWN");
}

export function ownerPasswordMarkup(status, language = "zh") {
  const L = strings(language);
  const head = `<section class="card" id="settings-owner-password"><h2>${L.title}</h2>`;
  if (!status) return `${head}<p class="meta">${L.localOnly}</p></section>`;
  if (!status.supported) return `${head}<p class="notice">${L.unsupported}</p></section>`;
  return `${head}<p>${L.intro}</p><p class="meta">${L.rules}</p>
    <form data-owner-password novalidate>
      <label class="form-label">${L.current}<input type="password" name="currentPassword" autocomplete="current-password" maxlength="256" required></label>
      <label class="form-label">${L.next}<input type="password" name="newPassword" autocomplete="new-password" minlength="16" maxlength="128" required></label>
      <label class="form-label">${L.confirmation}<input type="password" name="confirmation" autocomplete="new-password" minlength="16" maxlength="128" required></label>
      <div class="ask-actions"><button class="button accent" type="submit">${L.submit}</button></div>
    </form>
    <p class="notice warn" data-owner-password-message role="alert" hidden></p></section>`;
}

async function readCode(response) {
  try { const body = await response.json(); return typeof body?.code === "string" ? body.code : null; } catch { return null; }
}

export async function mountOwnerPassword({ app, language = "zh", notify = () => {}, fetcher = fetch, navigate = url => location.assign(url) }) {
  const L = strings(language);
  let status = null;
  try {
    const response = await fetcher("/api/owner-account/password", { cache: "no-store" });
    if (response.ok) { const body = await response.json(); status = { supported: body?.supported === true }; }
  } catch {}
  app.insertAdjacentHTML("beforeend", ownerPasswordMarkup(status, language));
  const jump = app.querySelector(".settings-jump");
  if (jump) {
    jump.insertAdjacentHTML("beforeend", `<a href="#settings-owner-password" data-owner-password-jump>${L.jump}</a>`);
    jump.querySelector("[data-owner-password-jump]").addEventListener("click", event => { event.preventDefault(); app.querySelector("#settings-owner-password")?.scrollIntoView({ behavior: "smooth" }); });
  }
  const form = app.querySelector("[data-owner-password]");
  if (!form) return;
  const message = app.querySelector("[data-owner-password-message]");
  const button = form.querySelector("button[type=submit]");
  const show = value => { message.textContent = value; message.hidden = false; };
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (button.disabled) return;
    const values = new FormData(form);
    const payload = { currentPassword: String(values.get("currentPassword") ?? ""), newPassword: String(values.get("newPassword") ?? ""), confirmation: String(values.get("confirmation") ?? "") };
    form.reset();
    message.hidden = true;
    button.disabled = true; button.textContent = L.busy;
    try {
      const session = await fetcher("/api/cloud-license/session", { cache: "no-store" });
      const csrf = session.ok ? (await session.json())?.csrf : null;
      if (typeof csrf !== "string") { show(ownerPasswordMessage("CLOUD_CSRF_REJECTED", language)); return; }
      const response = await fetcher("/api/owner-account/password", {
        method: "POST", cache: "no-store",
        headers: { "content-type": "application/json", "x-csrf-token": csrf },
        body: JSON.stringify(payload),
      });
      if (response.ok) { notify(L.done); show(L.done); setTimeout(() => navigate("/auth/login"), 1500); return; }
      show(ownerPasswordMessage(response.status === 401 ? "SIGN_IN_REQUIRED" : await readCode(response) ?? "UNKNOWN", language));
    } catch {
      show(ownerPasswordMessage("UNKNOWN", language));
    } finally {
      button.disabled = false; button.textContent = L.submit;
    }
  });
}
