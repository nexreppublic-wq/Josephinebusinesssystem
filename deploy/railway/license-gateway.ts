import { randomBytes, timingSafeEqual } from 'node:crypto';
import {CloudOwnerBootstrap} from './owner-bootstrap.js';
import {CloudOwnerStore} from './owner-store.js';
import {ownerSetupPage,ownerSetupScript,ownerSetupCss} from './owner-setup-page.js';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { CloudLicenseController, LicenseError } from '../../student-license.mjs';
import { PreviewOwnerAuth, type PreviewOwnerAuthConfig } from '../../apps/dashboard/preview-owner-auth.js';
import {createCachedReadinessProbe} from '../../apps/dashboard/cloud-health.js';
import {WebhookRejectionLog,fallbackWebhookCode,markWebhookRejection,webhookRejectionCode} from '../../integrations/whatsapp-cloud/webhook-rejection.js';

export interface CloudBusinessRuntime {
  stop(): Promise<void>;
  handleRequest(request: IncomingMessage, response: ServerResponse): void;
  health(): Promise<void>;
  observeMaintenance?(): Promise<boolean>;
}
export interface CloudGatewayOptions {
  runLicenseOperation?: <T>(work: () => Promise<T>) => Promise<T>;
  license: CloudLicenseController;
  authConfig?: PreviewOwnerAuthConfig;
  ownerSetup?: {store: CloudOwnerStore; expectedEmail: string; publicOrigin: string};
  startBusiness(auth: PreviewOwnerAuth): Promise<CloudBusinessRuntime>;
  validateStorage(): Promise<void>;
  now?: () => number;
  onFatal?: () => void;
  /** Deploy Logs line per rejected WhatsApp webhook (tests inject a collector). */
  webhookLog?: WebhookRejectionLog;
  /** Coarse cap on concurrent /webhooks/whatsapp requests before signature checks (default 64). */
  webhookMaxInFlight?: number;
}
const fatalMaintenanceObservationCodes=new Set([
  'CLOUD_FENCE_BINDING_CONFLICT','CLOUD_FENCE_FILE_INVALID','CLOUD_FENCE_LINK_FORBIDDEN',
  'CLOUD_FENCE_LOCK_CHANGED','CLOUD_FENCE_LOCK_INVALID','CLOUD_FENCE_LOCK_UNOWNED','CLOUD_FENCE_STATE_INVALID',
]);
export function isConfirmedFatalMaintenanceObservationFailure(error:unknown){
  return error instanceof Error&&fatalMaintenanceObservationCodes.has(error.message);
}
const csrfCookie = '__Host-cloud_csrf';
const cookie = (request: IncomingMessage, name: string) => request.headers.cookie?.split(';').map(part => part.trim())
  .find(part => part.startsWith(name + '='))?.slice(name.length + 1);
export async function runScheduledCloudLicenseMaintenance(license:CloudLicenseController,licenseOperation:<T>(work:()=>Promise<T>)=>Promise<T>){
  license.assertReady();
  if(!license.maintenanceDue())return {refreshAttempted:false as const};
  await licenseOperation(()=>license.maintain());
  return {refreshAttempted:true as const};
}
export function createCloudGatewayReadiness(options:{
  validateStorage:()=>Promise<void>;
  assertIdentity:()=>void;
  runtimeReadiness:()=>Promise<void>;
  timeoutMs?:number;
  cacheMs?:number;
  negativeCacheMs?:number;
}){
  return createCachedReadinessProbe({
    timeoutMs:options.timeoutMs??750,
    cacheMs:options.cacheMs??1000,
    negativeCacheMs:options.negativeCacheMs??250,
    check:async()=>{await options.validateStorage();options.assertIdentity();await options.runtimeReadiness();},
  });
}
const confirmedFatalReadinessCodes=new Set([
  'PGLITE_CORRUPT','MIGRATION_CHECKSUM_MISMATCH',
  'CLOUD_IDENTITY_MISSING_RECOVERY_REQUIRED','CLOUD_PROFILE_PATH_INVALID','CLOUD_PROFILE_PERMISSIONS_UNSAFE',
  'CLOUD_PROFILE_INVALID','CLOUD_REFUSES_DESKTOP_PROFILE','CLOUD_BINDING_MISMATCH',
  'CLOUD_INSTALLATION_KEY_INVALID','CLOUD_LICENSE_BINDING_MISMATCH','INVALID_DEVICE_KEY',
]);
function failureCode(error:unknown){
  if(error&&typeof error==='object'&&'code' in error&&typeof (error as {code?:unknown}).code==='string')return (error as {code:string}).code;
  return error instanceof Error?error.message:'';
}
export function isConfirmedFatalReadinessFailure(error:unknown){return confirmedFatalReadinessCodes.has(failureCode(error));}
const page = (login: boolean) => [
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>Student Business System — ' + (login ? 'Owner access' : 'Cloud license') + '</title>',
  '<link rel="stylesheet" href="/cloud-license.css"><script src="/cloud-license.js" defer></script>',
  '<body data-page="' + (login ? 'login' : 'license') + '"><main><p>Student Business System</p><h1 id="license-heading">' + (login ? 'Owner access' : 'Cloud license status') + '</h1>',
  '<p>This system and its operating costs belong to your Railway account.</p>',
  '<p>Use only credentials created for this installation. Never use your ChatGPT, Google, Railway, GitHub or email account password.</p>',
  '<noscript><p>JavaScript is required. Sensitive inputs and credential submission remain disabled.</p></noscript>',
  login
    ? '<form id="login" method="post" action="/auth/login"><fieldset disabled><label>Owner username<input name="username" autocomplete="username" required></label><label>Owner password<input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button></fieldset></form>'
    : '<section id="activation-controls"><p>Your desktop installation and this cloud installation use separate license slots. Your maximum installation count is defined by your signed license.</p><form id="otp" method="post" action="/api/cloud-license/send-otp"><fieldset disabled><label>Registered license email<input name="email" type="email" autocomplete="email" maxlength="254" required></label><button>Request email code</button></fieldset></form><form id="activate" method="post" action="/api/cloud-license/activate"><fieldset disabled><label>Email code<input name="code" type="password" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label><button>Verify and activate</button></fieldset></form><button id="refresh" type="button" disabled>Verify existing license online</button><p>Email verification does not replace License Authority approval.</p><p>Codes expire after 10 minutes. Do not share your code.</p></section><p><a id="dashboard" href="/" hidden>Open Dashboard</a></p>',
  '<p id="status" role="status">Preparing secure session. Credential submission is disabled.</p></main></body></html>',
].join('');
const browserScript = [
  "'use strict'; let csrf; let ready=false; let busy=false; const status = document.querySelector('#status');",
  "function setReady(value){ready=value;document.querySelectorAll('form fieldset').forEach(fieldset=>{fieldset.disabled=!ready;});const refresh=document.querySelector('#refresh');if(refresh)refresh.disabled=!ready;}",
  "function clearSecrets(){const code=document.querySelector('[name=code]');if(code)code.value='';const password=document.querySelector('[name=password]');if(password)password.value='';}",
  "async function session(){const r=await fetch('/api/cloud-license/session',{cache:'no-store'});if(!r.ok)throw new Error('SESSION_UNAVAILABLE');const data=await r.json();if(typeof data.csrf!=='string'||!/^[a-f0-9]{64}$/.test(data.csrf))throw new Error('SESSION_UNAVAILABLE');csrf=data.csrf;}",
  "async function post(path,body,form=false){if(!ready)throw new Error('SESSION_UNAVAILABLE');const r=await fetch(path,{method:'POST',headers:{'content-type':form?'application/x-www-form-urlencoded':'application/json','x-csrf-token':csrf},body:form?body:JSON.stringify(body)});if(!r.ok){let code='REQUEST_REJECTED';try{code=(await r.json()).code||code;}catch{}throw new Error(code);}return form?{}:r.json();}",
  "async function show(){const r=await fetch('/api/cloud-license/status',{cache:'no-store'});const s=await r.json();const active=s.runtimeState==='LICENSED_BUSINESS_READY'&&s.state==='ACTIVE';status.textContent=s.runtimeState+' / '+s.state;document.querySelector('#license-heading').textContent=active?'Cloud license active':'Activate your cloud installation';document.querySelector('#activation-controls').hidden=active;document.querySelector('#dashboard').hidden=!active;}",
  "function action(fn){return async event=>{event.preventDefault();if(!ready||busy){if(!ready)status.textContent='SESSION_UNAVAILABLE';clearSecrets();return;}busy=true;const button=event.target.querySelector?.('button')||event.target;button.disabled=true;try{await fn(event); }catch(e){status.textContent=e.message;}finally{busy=false;button.disabled=!ready;clearSecrets();}};}",
  // Install every submit guard before starting asynchronous work. HTML remains disabled if this script cannot run.
  "if(document.body.dataset.page==='login'){document.querySelector('#login').addEventListener('submit',action(async e=>{await post('/auth/login',new URLSearchParams(new FormData(e.target)),true);location.assign('/');}));}else{document.querySelector('#otp').addEventListener('submit',action(async e=>{await post('/api/cloud-license/send-otp',{email:e.target.elements.email.value});status.textContent='Check your registered email. Code expires in 10 minutes.';}));document.querySelector('#activate').addEventListener('submit',action(async e=>{await post('/api/cloud-license/activate',{code:e.target.elements.code.value});await show();}));document.querySelector('#refresh').addEventListener('click',action(async()=>{await post('/api/cloud-license/refresh',{});await show();}));}",
  "session().then(async()=>{setReady(true);if(document.body.dataset.page==='login'){status.textContent='Secure session ready.';}else{await show();}}).catch(()=>{setReady(false);clearSecrets();status.textContent='SESSION_UNAVAILABLE';});",
].join('\n');
const css = 'body{margin:0;background:#0b1720;color:#eef7f7;font:16px system-ui}main{max-width:520px;margin:6vh auto;padding:2rem;background:#14242f;border-radius:16px}label{display:block;margin:1rem 0}input{box-sizing:border-box;width:100%;padding:.8rem;margin-top:.4rem}button{padding:.8rem 1rem;cursor:pointer}button:disabled{opacity:.5}a{color:#b7e6ff}#status{overflow-wrap:anywhere}';

export function createCloudLicenseGateway(options: CloudGatewayOptions) {
  if (process.env.STUDENT_RUNTIME_MODE === 'RAILWAY_CLOUD_V1' && !options.runLicenseOperation) throw new Error('CLOUD_CONTROL_ADMISSION_REQUIRED');
  const licenseOperation = <T>(work: () => Promise<T>): Promise<T> => options.runLicenseOperation ? options.runLicenseOperation(work) : work();
  let auth = options.authConfig ? new PreviewOwnerAuth(options.authConfig) : undefined;
  const publicOrigin = options.authConfig?.publicOrigin ?? options.ownerSetup?.publicOrigin;
  if(!publicOrigin || !auth && !options.ownerSetup)throw Error('OWNER_CONFIGURATION_REQUIRED');
  const bootstrap=options.ownerSetup?new CloudOwnerBootstrap(options.ownerSetup.store,options.license,options.ownerSetup.expectedEmail,options.now):undefined;
  const now = options.now ?? Date.now;
  const expectedHost = new URL(publicOrigin).host;
  const csrfSessions = new Map<string, { token: string; until: number }>();
  const challenges = new Map<string, { id: string; until: number; lastRequest: number }>();
  const buckets = new Map<string, { count: number; until: number }>();
  // Wrong current passwords on the Settings password change, per Owner session and per network address.
  const passwordFailures = new Map<string, { count: number; until: number }>();
  let passwordChangeActive = false;
  let runtime: CloudBusinessRuntime | undefined;
  let state = auth?'RESTRICTED_LICENSE_ONBOARDING':'RESTRICTED_OWNER_SETUP';
  let transition: Promise<void> | undefined;
  let closing = false;
  let fatal = false;
  const fatalState = () => { if (fatal) return; options.license.pauseBusinessExecution(); fatal = true; state = 'FATAL_RUNTIME_OR_STORAGE'; options.onFatal?.(); };
  const readiness=createCloudGatewayReadiness({validateStorage:options.validateStorage,assertIdentity:()=>{options.license.assertIdentity();},runtimeReadiness:async()=>{
    if(state==='LICENSED_BUSINESS_READY'){
      try{options.license.assertReady();}catch{void pauseBusiness();throw new Error('CLOUD_LICENSE_NOT_READY');}
      if(runtime)await runtime.health();
    }
  }});
  const webhookLog = options.webhookLog ?? new WebhookRejectionLog();
  const webhookMaxInFlight = options.webhookMaxInFlight ?? 64;
  let webhookInFlight = 0;
  const send = (response: ServerResponse, status: number, body: unknown, type = 'application/json') => {
    response.writeHead(status, { 'content-type': type + '; charset=utf-8' });
    response.end(type === 'application/json' ? JSON.stringify(body) : String(body));
  };
  const fail = (response: ServerResponse, error: unknown, status = 400) => send(response, status,
    { code: error instanceof LicenseError ? error.code : error instanceof Error && /^OWNER_[A-Z_]+$/.test(error.message) ? error.message : 'CLOUD_REQUEST_REJECTED' });
  const hostRejected = (request: IncomingMessage, response: ServerResponse) => {
    const browserNavigation=request.method==='GET'&&String(request.headers.accept??'').includes('text/html');
    if(!browserNavigation)return fail(response,new LicenseError('CLOUD_HOST_REJECTED'),421);
    return send(response,421,'<!doctype html><html lang="zh-Hans"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>网址尚未完成设定</title><body><main><h1>网址尚未完成设定</h1><p>固定错误码：<code>CLOUD_HOST_REJECTED</code></p><p>目前网址与本系统核准的 PREVIEW_PUBLIC_ORIGIN 不一致。请不要反复登入或重新激活 License。</p><ol><li>在 Railway 先 Generate Domain（端口 8080）。</li><li>把完整 HTTPS Origin 填入 PREVIEW_PUBLIC_ORIGIN。</li><li>由负责人确认后再进行首次 Deploy。</li></ol></main></body></html>','text/html');
  };
  function limit(key: string, maximum: number, duration: number) {
    const at = now();
    for (const [id, bucket] of buckets) if (bucket.until <= at) buckets.delete(id);
    if (buckets.size >= 2048 && !buckets.has(key)) throw new LicenseError('CLOUD_RATE_LIMIT_WAIT');
    const bucket = buckets.get(key) ?? { count: 0, until: at + duration };
    if (++bucket.count > maximum) throw new LicenseError('CLOUD_RATE_LIMIT_WAIT');
    buckets.set(key, bucket);
  }
  function checkCsrf(request: IncomingMessage) {
    const id = cookie(request, csrfCookie);
    const saved = id && csrfSessions.get(id);
    const provided = request.headers['x-csrf-token'];
    if (!saved || saved.until <= now() || typeof provided !== 'string' || !/^[a-f0-9]{64}$/.test(provided)
        || !timingSafeEqual(Buffer.from(provided), Buffer.from(saved.token))) throw new LicenseError('CLOUD_CSRF_REJECTED');
  }
  function assertPasswordAttemptsAllowed(keys: string[]) {
    const at = now();
    for (const [id, entry] of passwordFailures) if (entry.until <= at) passwordFailures.delete(id);
    if (keys.some(key => (passwordFailures.get(key)?.count ?? 0) >= 5)) throw new LicenseError('OWNER_PASSWORD_CHANGE_LIMIT_WAIT');
  }
  function recordPasswordFailure(keys: string[]) {
    const at = now();
    for (const key of keys) {
      if (passwordFailures.size >= 2048 && !passwordFailures.has(key)) throw new LicenseError('OWNER_PASSWORD_CHANGE_LIMIT_WAIT');
      const entry = passwordFailures.get(key);
      passwordFailures.set(key, entry && entry.until > at ? { count: entry.count + 1, until: entry.until } : { count: 1, until: at + 15 * 60_000 });
    }
  }
  // A password change whose saved result is uncertain: end every Owner session, refuse every sign-in, and stop
  // through the existing fatal path (Railway restart policy is NEVER). After a later restart only the record on
  // disk decides which password is valid.
  function closeOwnerCredential(response: ServerResponse) {
    auth?.closeUntilRestart();
    challenges.clear();
    fatalState();
    response.setHeader('set-cookie', 'preview_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0');
    return fail(response, new LicenseError('OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN'), 503);
  }
  async function jsonBody(request: IncomingMessage, keys: string[]) {
    if (request.headers['content-type'] !== 'application/json') throw new LicenseError('CLOUD_JSON_REQUIRED');
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 2048) throw new LicenseError('CLOUD_REQUEST_TOO_LARGE');
      chunks.push(Buffer.from(chunk));
    }
    let body: Record<string, unknown>;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new LicenseError('CLOUD_REQUEST_INVALID'); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== keys.sort().join()) throw new LicenseError('CLOUD_REQUEST_FIELDS_INVALID');
    return body;
  }
  async function startVerifiedBusiness() {
    options.license.assertReady();
    if(!auth)throw new LicenseError('OWNER_SETUP_REQUIRED');
    const businessAuth=auth;
    if (fatal || closing) throw new LicenseError('CLOUD_RUNTIME_RECOVERY_REQUIRED');
    if (runtime && state === 'LICENSED_BUSINESS_READY') return;
    if (transition) { await transition; return startVerifiedBusiness(); }
    options.license.enableBusinessExecution();
    state = 'STARTING_LICENSED_BUSINESS';
    const pending = (async () => {
      try {
        const started = await options.startBusiness(businessAuth);
        runtime = started;
        if (closing) { await started.stop(); runtime = undefined; return; }
        options.license.assertReady();
        state = 'LICENSED_BUSINESS_READY';
      } catch (error) {
        options.license.pauseBusinessExecution();
        if (runtime) { await runtime.stop(); runtime = undefined; }
        if (error instanceof LicenseError) state = 'RESTRICTED_LICENSE_ONBOARDING';
        else fatalState();
        throw error;
      }
    })();
    transition = pending;
    try { await pending; } finally { if (transition === pending) transition = undefined; }
  }
  async function pauseBusiness() {
    options.license.pauseBusinessExecution();
    if (fatal) return;
    state = 'RESTRICTED_LICENSE_ONBOARDING';
    if (transition) {
      try { await transition; } catch {}
      state = 'RESTRICTED_LICENSE_ONBOARDING';
    }
    if (!runtime) return;
    const stopped = runtime; runtime = undefined;
    const pending = stopped.stop().catch(() => fatalState());
    transition = pending;
    const deadline = setTimeout(fatalState, 25_000); deadline.unref();
    try { await pending; } finally { clearTimeout(deadline); if (transition === pending) transition = undefined; }
  }
  async function maintain() {
    if (fatal || closing) return;
    try {
      if (runtime?.observeMaintenance && await runtime.observeMaintenance()) {
        state = 'PAUSED_FOR_VERIFIED_UPGRADE'; return;
      }
    } catch(error) {
      // Lock contention, timeouts and transient I/O skip only this observation.
      // Confirmed integrity/binding failures remain fail closed.
      if(isConfirmedFatalMaintenanceObservationFailure(error))fatalState();
      return;
    }
    try { await runScheduledCloudLicenseMaintenance(options.license,licenseOperation); }
    catch { await pauseBusiness(); }
  }
  const server = createServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('x-frame-options', 'DENY');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('strict-transport-security', 'max-age=31536000');
    response.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const path = new URL(request.url ?? '/', 'http://local').pathname;
      if (path === '/webhooks/whatsapp') response.once('finish', () => {
        if (response.statusCode >= 400) webhookLog.record(response.statusCode,
          webhookRejectionCode(response) ?? fallbackWebhookCode(response.statusCode), request.method);
      });
      if (path === '/livez' && request.method === 'GET') {
        if(fatal||closing)return send(response,503,{state:'FATAL_RUNTIME'});
        return send(response,200,{state:'LIVE'});
      }
      if (path === '/healthz' && request.method === 'GET') {
        if(fatal)return send(response,503,{state:'FATAL_RUNTIME_OR_STORAGE'});
        if(closing)return send(response,503,{state:'CLOSING'});
        try {
          await readiness();
          return send(response, 200, { state });
        } catch(error) {
          if(isConfirmedFatalReadinessFailure(error)){fatalState();return send(response,503,{state:'FATAL_RUNTIME_OR_STORAGE'});}
          return send(response,503,{state:'READINESS_NOT_READY',code:'CLOUD_READINESS_NOT_READY'});
        }
      }
      if (request.headers.host !== expectedHost) {
        if (path === '/webhooks/whatsapp') markWebhookRejection(response, 'CLOUD_HOST_REJECTED');
        return hostRejected(request,response);
      }
      // Meta's WhatsApp webhook carries no Origin and has no Owner session: it is authenticated further down by
      // the channel's Verify Token (GET) and X-Hub-Signature-256 HMAC (POST). So only this exact path skips the
      // Origin/CSRF and Owner-login checks; Host (above), License dispatch and business readiness still apply.
      if (path === '/webhooks/whatsapp') {
        if (request.method !== 'GET' && request.method !== 'POST') {
          markWebhookRejection(response, 'METHOD_NOT_ALLOWED');
          return send(response, 405, { code: 'METHOD_NOT_ALLOWED' });
        }
        // Before the signature is checked every caller is anonymous and, behind Railway's proxy, all callers share one
        // socket address (X-Forwarded-For is client-controlled and is never read). So there is no per-address or
        // per-request count here that anonymous traffic could use up for Meta: only a coarse cap on concurrent webhook
        // requests (bodies are size-limited and the server has request/header timeouts). Signed requests get their own
        // count budget in the WhatsApp handler, after the Verify Token / HMAC check.
        if (webhookInFlight >= webhookMaxInFlight) {
          markWebhookRejection(response, 'WEBHOOK_BUSY');
          return send(response, 503, { code: 'WEBHOOK_BUSY' });
        }
        webhookInFlight += 1;
        let released = false;
        const release = () => { if (!released) { released = true; webhookInFlight -= 1; } };
        response.once('finish', release); response.once('close', release);
        try { options.license.assertDispatchReady(); }
        catch {
          markWebhookRejection(response, 'STUDENT_LICENSE_REQUIRED');
          return fail(response, new LicenseError('STUDENT_LICENSE_REQUIRED'), 403);
        }
        if (fatal || state !== 'LICENSED_BUSINESS_READY' || !runtime) {
          markWebhookRejection(response, 'CLOUD_BUSINESS_NOT_READY');
          return send(response, 503, { code: 'CLOUD_BUSINESS_NOT_READY' });
        }
        runtime.handleRequest(request, response);
        return;
      }
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method ?? '')) {
        if (request.headers.origin !== publicOrigin || request.headers['sec-fetch-site'] === 'cross-site') return fail(response, new LicenseError('CLOUD_ORIGIN_REJECTED'), 403);
        if (path.startsWith('/api/extensions/')) checkCsrf(request);
      }
      // No site-wide per-address request count (v2.3.3 P4, as FIX6): login, CSRF session, password change,
      // License and OTP keep their own limits below, and Owner sign-in keeps its failed-attempt lockout.
      if (path === '/api/cloud-license/session' && request.method === 'GET') {
        for (const [id, value] of csrfSessions) if (value.until <= now()) csrfSessions.delete(id);
        let id = cookie(request, csrfCookie);
        let saved = id && csrfSessions.get(id);
        if (!saved || saved.until <= now()) {
          limit('session:' + (request.socket.remoteAddress ?? 'unknown'), 20, 60_000);
          if (csrfSessions.size >= 512) throw new LicenseError('CLOUD_SESSION_LIMIT_WAIT');
          id = randomBytes(32).toString('hex'); saved = { token: randomBytes(32).toString('hex'), until: now() + 15 * 60_000 };
          csrfSessions.set(id, saved);
          response.setHeader('set-cookie', csrfCookie + '=' + id + '; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=900');
        }
        return send(response, 200, { csrf: saved.token });
      }
      if (path === '/setup' && request.method === 'GET' && bootstrap && !auth) return send(response,200,ownerSetupPage,'text/html');
      if (path === '/setup' && request.method === 'GET') {response.writeHead(303,{location:'/auth/login'});response.end();return;}
      if (path === '/owner-setup.js' && request.method === 'GET') return send(response,200,ownerSetupScript,'text/javascript');
      if (path === '/owner-setup.css' && request.method === 'GET') return send(response,200,ownerSetupCss,'text/css');
      if (path === '/api/cloud-owner/status' && request.method === 'GET') {
        checkCsrf(request); if(!bootstrap || auth)throw new LicenseError('OWNER_ALREADY_CONFIGURED');
        return send(response,200,await bootstrap.status(cookie(request,csrfCookie)!));
      }
      if (path.startsWith('/api/cloud-owner/') && request.method === 'POST') {
        checkCsrf(request);
        if(!bootstrap || auth)throw new LicenseError('OWNER_ALREADY_CONFIGURED');
        const setupSession=cookie(request,csrfCookie)!;
        if(path==='/api/cloud-owner/send-otp'){await jsonBody(request,[]);return send(response,200,await licenseOperation(()=>bootstrap.request(setupSession)));}
        if(path==='/api/cloud-owner/verify'){const body=await jsonBody(request,['code']);return send(response,200,await licenseOperation(()=>bootstrap.verify(setupSession,body.code)));}
        if(path==='/api/cloud-owner/recover'){
          const body=await jsonBody(request,['confirmation']); const recovered=await licenseOperation(()=>bootstrap.recover(setupSession,body.confirmation));
          if(recovered.stage==='READY'){
            const configured=await options.ownerSetup!.store.authConfig(publicOrigin); if(!configured)throw new LicenseError('OWNER_SETUP_REQUIRED');
            auth=new PreviewOwnerAuth(configured); state='RESTRICTED_LICENSE_ONBOARDING'; auth.establishSession(response); await startVerifiedBusiness();
          }
          return send(response,200,recovered);
        }
        if(path==='/api/cloud-owner/complete'){
          const body=await jsonBody(request,['username','password','confirmation']);
          const completed=await licenseOperation(()=>bootstrap.complete(setupSession,body.username,body.password,body.confirmation));
          const configured=await options.ownerSetup!.store.authConfig(publicOrigin);
          if(!configured)throw new LicenseError('OWNER_SETUP_REQUIRED');
          auth=new PreviewOwnerAuth(configured);state='RESTRICTED_LICENSE_ONBOARDING';auth.establishSession(response);
          await startVerifiedBusiness();
          return send(response,200,completed);
        }
        return send(response,404,{code:'NOT_FOUND'});
      }
      if(!auth){
        if(path==='/cloud-license.css' && request.method==='GET')return send(response,200,css,'text/css');
        if(path.startsWith('/api/') || request.method!=='GET')return send(response,403,{code:'OWNER_SETUP_REQUIRED'});
        response.writeHead(303,{location:'/setup'});response.end();return;
      }
      if (path === '/auth/login' && request.method === 'GET') return send(response, 200, page(true), 'text/html');
      if ((path === '/cloud-license.js' || path === '/cloud-license.css') && request.method === 'GET') return send(response, 200,
        path.endsWith('.js') ? browserScript : css, path.endsWith('.js') ? 'text/javascript' : 'text/css');
      if (path === '/auth/login' || path === '/auth/logout') {
        if (request.method !== 'POST') return send(response, 404, { code: 'NOT_FOUND' });
        checkCsrf(request);
        if (path === '/auth/login') {
          if (auth.closed) return fail(response, new LicenseError('OWNER_CREDENTIAL_RESTART_REQUIRED'), 503);
          limit('login:' + (request.socket.remoteAddress ?? 'unknown'), 20, 15 * 60_000);
          if (request.headers['content-type'] !== 'application/x-www-form-urlencoded') throw new LicenseError('CLOUD_LOGIN_CONTENT_TYPE_REQUIRED');
        } else {
          if (!auth.authorized(request)) return auth.reject(request, response);
          challenges.delete(cookie(request, 'preview_session') ?? '');
        }
        await auth.handle(request, response); return;
      }
      if (!auth.authorized(request)) return auth.reject(request, response);
      if (path === '/api/owner-account/password') {
        // Host and Origin were checked above for every request; this route also needs the CSRF token,
        // an Owner session and the current password. Credentials set by Railway variables cannot change here.
        if (request.method === 'GET') return send(response, 200, { supported: Boolean(options.ownerSetup), minimumLength: 16, maximumLength: 128 });
        if (request.method !== 'POST') return send(response, 405, { code: 'METHOD_NOT_ALLOWED' });
        checkCsrf(request);
        if (!options.ownerSetup) throw new LicenseError('OWNER_PASSWORD_CHANGE_NOT_SUPPORTED');
        const session = cookie(request, 'preview_session')!, address = request.socket.remoteAddress ?? 'unknown';
        const keys = ['session:' + session, 'address:' + address];
        assertPasswordAttemptsAllowed(keys);
        limit('password:' + address, 10, 15 * 60_000);
        if (passwordChangeActive) throw new LicenseError('OWNER_PASSWORD_CHANGE_IN_PROGRESS');
        const body = await jsonBody(request, ['currentPassword', 'newPassword', 'confirmation']);
        passwordChangeActive = true;
        try {
          const owner = auth;
          let prepared: PreviewOwnerAuthConfig;
          // The new credential is prepared in memory and checked before anything is written; it becomes active only
          // after the record is saved. Anything failing after the rename has started fails closed (no old password).
          try { prepared = await options.ownerSetup.store.changePassword(body.currentPassword, body.newPassword, body.confirmation, publicOrigin, next => owner.assertReplaceable(next)); }
          catch (error) {
            if (error instanceof Error && error.message === 'OWNER_CURRENT_PASSWORD_INVALID') { recordPasswordFailure(keys); return fail(response, error, 403); }
            if (error instanceof Error && error.message === 'OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN') return closeOwnerCredential(response);
            throw error;
          }
          try { owner.replaceCredential(prepared); } catch { return closeOwnerCredential(response); }
          challenges.clear();
          for (const key of keys) passwordFailures.delete(key);
        } finally { passwordChangeActive = false; }
        response.setHeader('set-cookie', 'preview_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0');
        return send(response, 200, { changed: true, signInAgain: true });
      }
      if (path === '/license' && request.method === 'GET') return send(response, 200, page(false), 'text/html');
      if (path === '/api/cloud-license/status' && request.method === 'GET') return send(response, 200, { ...options.license.status(), runtimeState: state });
      if (path === '/' && request.method === 'GET' && state !== 'LICENSED_BUSINESS_READY' && !fatal) {
        response.writeHead(303, { location: '/license' }); response.end(); return;
      }
      if (path.startsWith('/api/cloud-license/') && request.method === 'POST') {
        checkCsrf(request);
        const session = cookie(request, 'preview_session')!;
        limit('license:' + session, 12, 60_000);
        if (path === '/api/cloud-license/send-otp') {
          if (options.license.status().active) throw new LicenseError('CLOUD_LICENSE_ALREADY_ACTIVE');
          const body = await jsonBody(request, ['email']);
          const previous = challenges.get(session);
          if (previous && now() - previous.lastRequest < 60_000) throw new LicenseError('OTP_RATE_LIMIT_WAIT');
          const at = now();
          challenges.set(session, { id: '', until: at, lastRequest: at }); // An ambiguous delivery never triggers automatic resend.
          const challenge = await licenseOperation(() => options.license.requestOtp(body.email as string));
          challenges.set(session, { id: challenge.challengeId, until: at + challenge.expiresIn * 1000, lastRequest: at });
          return send(response, 200, { expiresIn: challenge.expiresIn });
        }
        if (path === '/api/cloud-license/activate') {
          if (options.license.status().active) throw new LicenseError('CLOUD_LICENSE_ALREADY_ACTIVE');
          const body = await jsonBody(request, ['code']);
          const challenge = challenges.get(session);
          if (!challenge?.id || challenge.until <= now()) throw new LicenseError('CLOUD_SESSION_CHALLENGE_REQUIRED');
          await licenseOperation(() => options.license.activate(challenge.id, body.code as string));
          challenges.delete(session);
          await startVerifiedBusiness();
          return send(response, 200, { ...options.license.status(), runtimeState: state });
        }
        if (path === '/api/cloud-license/refresh') {
          await jsonBody(request, []);
          try { await licenseOperation(() => options.license.refresh()); }
          catch (error) { if (!options.license.status().active) await pauseBusiness(); throw error; }
          await startVerifiedBusiness();
          return send(response, 200, { ...options.license.status(), runtimeState: state });
        }
        return send(response, 404, { code: 'NOT_FOUND' });
      }
      try { options.license.assertDispatchReady(); }
      catch { void pauseBusiness(); return fail(response, new LicenseError('STUDENT_LICENSE_REQUIRED'), 403); }
      if (fatal || state !== 'LICENSED_BUSINESS_READY' || !runtime) return send(response, 503, { code: 'CLOUD_BUSINESS_NOT_READY' });
      // Existing Dashboard CSP and approval/authentication middleware apply to business requests.
      runtime.handleRequest(request, response);
    } catch (error) {
      if (error instanceof LicenseError) markWebhookRejection(response, error.code);
      if (!response.headersSent) fail(response, error, error instanceof LicenseError && /LIMIT_WAIT$/.test(error.code) ? 429 : 400);
      else response.destroy();
    }
  });
  // Large uploads get the Node default of 300 seconds (v2.3.3 P3, as FIX6); slow headers are still cut at 15 seconds.
  server.requestTimeout = 300_000; server.headersTimeout = 15_000; server.maxHeadersCount = 50;
  const timer = setInterval(() => { void maintain(); }, 30_000); timer.unref();
  let shutdown: Promise<void> | undefined;
  return {
    server, startVerifiedBusiness, maintain,
    stop() {
      if (shutdown) return shutdown;
      closing = true; options.license.pauseBusinessExecution(); bootstrap?.close(); clearInterval(timer); csrfSessions.clear(); challenges.clear();
      shutdown = (async () => {
        const close = server.listening ? new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())) : Promise.resolve();
        if (transition) { try { await transition; } catch {} }
        const active = runtime; runtime = undefined;
        await Promise.all([close, active?.stop()]);
      })();
      return shutdown;
    },
  };
}
