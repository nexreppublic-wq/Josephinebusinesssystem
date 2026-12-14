import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { authorityRequest, LicenseError, localLicenseStatus, refreshLicense, storeLicense } from "./student-license.mjs";

export const activationHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Activate your AI Business System</title><link rel="stylesheet" href="/activation.css"></head><body><main><h1>Activate your<br>AI Business System</h1><p class="intro">激活您的 AI Business System</p><p>Use the email registered for your purchase. Your Company Brain, customers and API keys stay in your own system.</p><form id="activation"><label for="email">Registered email / 注册邮箱</label><input id="email" name="email" type="email" autocomplete="email" maxlength="254" required><button id="send" type="button">Send OTP / 发送验证码</button><button id="change-email" type="button" class="secondary" hidden>Change email / 更改邮箱</button><section id="code-step" hidden><label for="code">Email code / 邮箱验证码</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"><p class="hint">Expires in 10 minutes. Check your inbox and spam folder. 验证码十分钟内有效。</p><button type="submit">Activate this device / 激活此设备</button></section></form><p id="notice" role="status" aria-live="polite"></p><section id="success" hidden><h2>AI BUSINESS SYSTEM ACTIVATED</h2><dl><dt>Licensed to / 授权邮箱</dt><dd id="identity"></dd><dt>License / 授权状态</dt><dd>ACTIVE</dd><dt>Devices / 设备</dt><dd id="devices"></dd></dl><button id="continue">Continue Setup / 继续</button></section><button id="refresh" class="secondary" hidden>Refresh license / 更新授权</button><footer>No license key to copy. Maximum 6 ACTIVE installations per student. Before using more than two installations, install the six-seat compatibility update on every installation. For a lost device, ask your course administrator to release its slot.<br>无需输入授权密钥。每位学员最多六个ACTIVE安装席位，超过两套前须先为所有安装应用六席位兼容更新；更换设备请联系课程管理员。</footer></main><script src="/activation.js" defer></script></body></html>`;
const css = `:root{color-scheme:dark;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#0b1720;color:#eef7f7}*{box-sizing:border-box}body{margin:0;padding:48px 24px}main{max-width:520px;margin:auto}h1{font-size:clamp(28px,5vw,40px);line-height:1.15;letter-spacing:-.025em;margin:0 0 12px}h2{font-size:21px;line-height:1.4}p,footer{color:#bdced4;line-height:1.65}p{margin:12px 0 24px}.intro{color:#efad79;font-size:20px}form,section{margin-top:28px}label{display:block;margin-bottom:8px;font-weight:600}input,button{font:inherit;min-height:48px;border-radius:8px;width:100%}input{background:#14242f;border:1px solid #6f8792;color:#eef7f7;padding:12px;caret-color:#ffad72}button{background:#ef853c;color:#17212a;border:0;padding:12px 16px;font-weight:700;cursor:pointer;margin-top:14px;transition:background .15s ease-out}button:hover{background:#ffab70}button:disabled{background:#3f515d;color:#c0cbd1;cursor:wait}input:focus-visible,button:focus-visible{outline:3px solid #ffbd8d;outline-offset:4px}::selection{background:#efad79;color:#10202b}footer{font-size:14px;margin-top:32px;padding-top:20px;border-top:1px solid #425763}.hint{font-size:14px;margin:10px 0}.secondary{background:#223947;color:#eef7f7}dl{display:grid;grid-template-columns:1fr;gap:6px}dt{color:#bdced4;margin-top:12px}dd{margin:0;overflow-wrap:anywhere;font-weight:600;font-variant-numeric:tabular-nums}#notice{overflow-wrap:anywhere}#notice.error{color:#ffbdaf}[hidden]{display:none!important}@media(max-width:480px){body{padding:28px 20px}footer{margin-top:24px}}`;
const secondaryHoverCss = ".secondary:hover{background:#335263}";
const js = `const $=id=>document.getElementById(id);let challenge=null;let cooldownUntil=0;let working=false;
async function api(path,body){const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const v=await r.json();if(!r.ok)throw Error(v.code||'ACTIVATION_REQUEST_FAILED');return v}
function notice(text,error=false){$('notice').textContent=text;$('notice').className=error?'error':''}
function buttons(){document.querySelectorAll('button').forEach(b=>b.disabled=working);const wait=Math.max(0,Math.ceil((cooldownUntil-Date.now())/1000));$('send').disabled=working||wait>0;$('send').textContent=wait>0?'Resend in '+wait+'s / '+wait+'秒后重发':challenge?'Resend code / 重发验证码':'Send OTP / 发送验证码'}
function busy(value){working=value;buttons()}
const cooldownTimer=setInterval(buttons,1000);
function failure(e){const messages={LICENSE_POLICY_V2_REQUIRES_AUTHORITY_UPDATE:'The license service needs its six-seat policy update. Contact your administrator. No extra activation or fallback was attempted. / 授权服务尚需更新六席位政策，请联系管理员；没有额外激活或回退。',OTP_INVALID_EXPIRED_OR_USED:'The code is invalid, expired or already used. Check the newest email, or resend after the countdown. / 验证码无效或已过期，请查看最新邮件，或等倒数结束重发。',OTP_REQUIRED:'Enter the six-digit email code. / 请输入六位邮箱验证码。',DEVICE_LIMIT_REACHED_CONTACT_ADMIN:'All available installation slots are in use. Ask your course administrator to release the old device before replacing it. / 可用安装席位已用完，请联系课程管理员释放旧设备。',DEVICE_NOT_ACTIVE:'This installation was released or does not match its record. Contact your course administrator for controlled replacement. / 此设备授权已释放或不匹配，请联系课程管理员。',ENTITLEMENT_NOT_ACTIVE:'Your email is verified, but no active FULL-payment entitlement is available. Contact your course administrator. / 邮箱已验证，但没有有效的全款授权，请联系课程管理员。',LICENSE_AUTHORITY_UNAVAILABLE_NO_RETRY:'The license service cannot be reached. Check internet access and try again later. An existing valid offline license remains usable. / 暂时无法连接授权服务，请检查网络后稍后再试；已有有效离线授权仍可使用。',EMAIL_DELIVERY_UNAVAILABLE_NO_RETRY:'Email delivery could not be confirmed. Check your inbox before requesting another code; no automatic resend occurred. / 邮件发送尚未确认，请先检查邮箱；系统没有自动重发。',OTP_RATE_LIMIT_WAIT:'Too many code requests. Wait at least one minute; after three sends, wait for the hourly limit to reset. / 发码过于频繁，请等一分钟；每小时最多三次。'};notice((messages[e.message]||'Activation could not complete. Check the registered email or contact your course administrator. / 暂时无法激活，请检查注册邮箱或联系课程管理员。')+' Support code: '+e.message,true)}
function show(v){if(!v.active)return;$('activation').hidden=true;$('success').hidden=false;$('identity').textContent=v.identity;$('devices').textContent=v.devices+' / '+v.maxDevices;$('refresh').hidden=false;notice(v.refreshDue?'Please refresh your license when online / 请联网更新授权。':'Your independent system is ready to continue. / 授权已完成。')}
$('send').onclick=async()=>{if(!$('email').reportValidity())return;busy(true);notice('Sending… / 正在发送…');try{const v=await api('/api/send-otp',{email:$('email').value.trim()});challenge=v.challenge_id;cooldownUntil=Date.now()+60000;$('email').readOnly=true;$('change-email').hidden=false;$('code-step').hidden=false;$('code').required=true;$('code').focus();notice('If this address can receive mail, a code will arrive shortly. No code? Check spam or contact your administrator. / 请检查邮箱及垃圾邮件。')}catch(e){failure(e)}finally{busy(false)}};
$('change-email').onclick=()=>{challenge=null;cooldownUntil=0;$('email').readOnly=false;$('code').value='';$('code').required=false;$('code-step').hidden=true;$('change-email').hidden=true;notice('Enter the email registered for your purchase. / 请输入购买时登记的邮箱。');buttons();$('email').focus()};
$('activation').onsubmit=async e=>{e.preventDefault();if(!challenge)return;busy(true);notice('Verifying entitlement and device… / 正在验证授权和设备…');try{show(await api('/api/activate',{challenge_id:challenge,code:$('code').value}));$('code').value=''}catch(e){failure(e)}finally{busy(false)}};
$('continue').onclick=async()=>{busy(true);try{await api('/api/continue',{});clearInterval(cooldownTimer);notice('Continue in the setup window. You may close this tab. / 请回到安装窗口，可关闭此页面。')}catch(e){failure(e)}finally{busy(false)}};
$('refresh').onclick=async()=>{busy(true);try{show(await api('/api/refresh',{}))}catch(e){failure(e)}finally{busy(false)}};
fetch('/api/status').then(r=>r.json()).then(show).catch(failure);`;
export async function createActivationServer({ policy, directory, installation, timeoutMs = 30 * 60 * 1000, transport = fetch }) {
  const capability = randomBytes(32).toString("hex");
  let origin;
  let finish, fail;
  const completed = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  // A caller can inspect the server before awaiting completed without unhandled rejection.
  completed.catch(() => undefined);
  const status = () => {
    try { const result = localLicenseStatus(directory, policy, installation); return { active: true, identity: result.claims.sub, devices: result.claims.devices, maxDevices:result.claims.max_devices, refreshDue: result.refreshDue }; }
    catch { return { active: false }; }
  };
  const server = createServer(async (req, res) => {
    const send = (code, value, type = "application/json") => { res.writeHead(code, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'" }); res.end(typeof value === "string" ? value : JSON.stringify(value)); };
    try {
      if (req.headers.host !== new URL(origin).host) throw new LicenseError("LOCAL_ORIGIN_REJECTED");
      const path = new URL(req.url, origin).pathname;
      if (req.method === "GET" && path === "/") { res.setHeader("set-cookie", `activation=${capability}; HttpOnly; SameSite=Strict; Path=/`); return send(200, activationHtml, "text/html"); }
      if (req.method === "GET" && path === "/activation.js") return send(200, js, "text/javascript");
      if (req.method === "GET" && path === "/activation.css") return send(200, css + secondaryHoverCss, "text/css");
      if (!req.headers.cookie?.split(";").map(s => s.trim()).includes(`activation=${capability}`)) throw new LicenseError("LOCAL_SESSION_REQUIRED");
      if (req.method === "GET" && path === "/api/status") return send(200, status());
      if (req.method !== "POST" || req.headers.origin !== origin || req.headers["sec-fetch-site"] === "cross-site" || req.headers["content-type"] !== "application/json") throw new LicenseError("LOCAL_ORIGIN_REJECTED");
      const chunks = []; let length = 0;
      for await (const chunk of req) { length += chunk.length; if (length > 2048) throw new LicenseError("REQUEST_TOO_LARGE"); chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const exact = keys => { if (!body || Array.isArray(body) || Object.keys(body).sort().join() !== [...keys].sort().join()) throw new LicenseError("INVALID_REQUEST_FIELDS"); };
      if (path === "/api/send-otp") {
        exact(["email"]);
        return send(200, await authorityRequest(policy, "/v1/otp", { email: body.email, installation_id: installation.id, public_key: installation.public_key }, transport));
      }
      if (path === "/api/activate") {
        exact(["challenge_id", "code"]);
        const payload = { operation: "activate", challenge_id: body.challenge_id, code: body.code, installation_id: installation.id, public_key: installation.public_key };
        const result = await authorityRequest(policy, "/v2/activate", { ...payload, proof: installation.prove(payload) }, transport);
        storeLicense(directory, result.license, policy, installation);
        return send(200, status());
      }
      if (path === "/api/refresh") { exact([]); await refreshLicense(directory, policy, installation, transport); return send(200, status()); }
      if (path === "/api/continue") { exact([]); if (!status().active) throw new LicenseError("LICENSE_ACTIVATION_REQUIRED"); send(200, { continued: true }); finish(); return; }
      return send(404, { code: "NOT_FOUND" });
    } catch (error) { send(400, { code: error instanceof LicenseError ? error.code : "ACTIVATION_REQUEST_INVALID" }); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  const deadline = setTimeout(() => fail(new LicenseError("ACTIVATION_WINDOW_TIMED_OUT_RUN_SETUP_AGAIN")), timeoutMs);
  return { url: `${origin}/`, completed, close: async () => { clearTimeout(deadline); await new Promise(resolve => server.close(resolve)); } };
}
