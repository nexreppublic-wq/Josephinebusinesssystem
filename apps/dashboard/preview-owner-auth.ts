import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const sessionLifetimeMs = 8 * 60 * 60 * 1_000;
const attemptWindowMs = 15 * 60 * 1_000;

export interface PreviewOwnerAuthConfig {
  username: string;
  passwordSalt: Buffer;
  passwordHash: Buffer;
  scrypt: { version: 0 | 1; N: number; r: number; p: number; maxmem: number; keyLength: number };
  publicOrigin: string;
}

export const cloudOwnerScryptV1 = Object.freeze({ version: 1 as const, N: 16_384, r: 8, p: 1, maxmem: 33_554_432, keyLength: 64 });

export function loadPreviewOwnerAuthConfig(environment: Readonly<Record<string, string | undefined>>): PreviewOwnerAuthConfig {
  const username = environment.PREVIEW_OWNER_USERNAME?.trim();
  const encoded = environment.PREVIEW_OWNER_PASSWORD_SCRYPT?.trim();
  const publicOrigin = environment.PREVIEW_PUBLIC_ORIGIN?.trim();
  const legacy = encoded?.match(/^scrypt\$([a-f0-9]{32,})\$([a-f0-9]{128})$/i);
  const versioned = encoded?.match(/^scrypt-v1\$(\d+)\$(\d+)\$(\d+)\$(\d+)\$(\d+)\$([a-f0-9]{32})\$([a-f0-9]{128})$/i);
  if (!username || (!legacy && !versioned) || !publicOrigin) throw new Error("Preview owner authentication configuration is incomplete.");
  const scrypt = versioned ? {
    version: 1 as const, N: Number(versioned[1]), r: Number(versioned[2]), p: Number(versioned[3]),
    maxmem: Number(versioned[4]), keyLength: Number(versioned[5]),
  } : { ...cloudOwnerScryptV1, version: 0 as const };
  if (versioned && (scrypt.N !== cloudOwnerScryptV1.N || scrypt.r !== cloudOwnerScryptV1.r || scrypt.p !== cloudOwnerScryptV1.p
      || scrypt.maxmem !== cloudOwnerScryptV1.maxmem || scrypt.keyLength !== cloudOwnerScryptV1.keyLength)) {
    throw new Error("Preview owner authentication configuration is incomplete.");
  }
  const origin = new URL(publicOrigin);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("PREVIEW_PUBLIC_ORIGIN must be an HTTPS origin.");
  }
  const salt = legacy?.[1] ?? versioned![6]; const hash = legacy?.[2] ?? versioned![7];
  return { username, passwordSalt: Buffer.from(salt!, "hex"), passwordHash: Buffer.from(hash!, "hex"), scrypt, publicOrigin: origin.origin };
}

function respond(response: ServerResponse, status: number, body: string, type: string) {
  response.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(body);
}

const loginPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preview owner access</title><style>body{font:16px system-ui;background:#0b1720;color:#eef7f7;min-height:100vh;display:grid;place-items:center;margin:0}main{width:min(90vw,360px);padding:2rem;background:#14242f;border:1px solid #2e4851;border-radius:18px}h1{font-size:1.5rem}label{display:block;margin:1rem 0}input{box-sizing:border-box;width:100%;padding:.8rem;margin-top:.4rem;background:#0b1720;border:1px solid #53717a;border-radius:8px;color:white}button{padding:.8rem 1rem;background:#ef853c;border:0;border-radius:8px;font-weight:700;cursor:pointer;width:100%}p{color:#b9cbd0}</style><main><h1>Owner access / 负责人登录</h1><p>Sign in to the private Preview workspace.</p><form action="/auth/login" method="post"><label>Username / 用户名<input name="username" autocomplete="username" required></label><label>Password / 密码<input name="password" type="password" autocomplete="current-password" required></label><button type="submit">Sign in / 登录</button></form></main></html>`;

export class PreviewOwnerAuth {
  readonly #sessions = new Map<string, number>();
  readonly #attempts = new Map<string, { count: number; until: number }>();
  #config: PreviewOwnerAuthConfig;
  #closed = false;
  constructor(config: PreviewOwnerAuthConfig) { this.#config = config; }
  get config(): PreviewOwnerAuthConfig { return this.#config; }
  get closed(): boolean { return this.#closed; }

  /** Checked before a password change writes anything, so the later switch cannot be refused. */
  assertReplaceable(next: PreviewOwnerAuthConfig): void {
    if (this.#closed) throw new Error("OWNER_CREDENTIAL_RESTART_REQUIRED");
    if (next.username !== this.#config.username || next.publicOrigin !== this.#config.publicOrigin) throw new Error("OWNER_CREDENTIAL_BINDING_MISMATCH");
  }

  /** After a password change is saved: the new hash takes effect and every Owner session ends, this device included. */
  replaceCredential(next: PreviewOwnerAuthConfig): void {
    this.assertReplaceable(next);
    this.#config = next;
    this.#sessions.clear();
  }

  /** Fail-closed: every Owner session ends and no sign-in is accepted until the process restarts and reads the record again. */
  closeUntilRestart(): void {
    this.#closed = true;
    this.#sessions.clear();
  }

  establishSession(response: ServerResponse): void {
    if (this.#closed) throw new Error("OWNER_CREDENTIAL_RESTART_REQUIRED");
    const token = randomBytes(32).toString("hex");
    this.#sessions.set(token, Date.now() + sessionLifetimeMs);
    response.setHeader("set-cookie", `preview_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${sessionLifetimeMs / 1_000}`);
  }

  authorized(request: IncomingMessage): boolean {
    if (this.#closed) return false;
    const token = request.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith("preview_session="))?.slice("preview_session=".length);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return false;
    const expires = this.#sessions.get(token);
    if (!expires) return false;
    if (expires <= Date.now()) { this.#sessions.delete(token); return false; }
    return true;
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const pathname = new URL(request.url ?? "/", "http://local").pathname;
    if (pathname === "/auth/login" && request.method === "GET") {
      respond(response, 200, loginPage, "text/html; charset=utf-8"); return true;
    }
    if (pathname === "/auth/login" && request.method === "POST") {
      if (this.#closed) { respond(response, 503, "Owner sign-in is closed until the system restarts.", "text/plain; charset=utf-8"); return true; }
      let body = "";
      for await (const chunk of request) {
        body += String(chunk);
        if (body.length > 4_096) { respond(response, 413, "Request too large.", "text/plain; charset=utf-8"); return true; }
      }
      const key = request.socket.remoteAddress ?? "unknown";
      const current = this.#attempts.get(key);
      if (current && current.until > Date.now() && current.count >= 5) {
        respond(response, 429, "Please try again later.", "text/plain; charset=utf-8"); return true;
      }
      const values = new URLSearchParams(body);
      const candidate = scryptSync(values.get("password") ?? "", this.config.passwordSalt, this.config.scrypt.keyLength, {
        N: this.config.scrypt.N, r: this.config.scrypt.r, p: this.config.scrypt.p, maxmem: this.config.scrypt.maxmem,
      });
      const valid = timingSafeEqual(candidate, this.config.passwordHash) && values.get("username") === this.config.username;
      if (!valid) {
        this.#attempts.set(key, { count: current && current.until > Date.now() ? current.count + 1 : 1, until: current && current.until > Date.now() ? current.until : Date.now() + attemptWindowMs });
        respond(response, 401, "Invalid owner credentials.", "text/plain; charset=utf-8"); return true;
      }
      this.#attempts.delete(key);
      this.establishSession(response);
      response.writeHead(303, {
        location: "/#/home", "cache-control": "no-store",
      });
      response.end(); return true;
    }
    if (pathname === "/auth/logout" && request.method === "POST") {
      const token = request.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith("preview_session="))?.slice("preview_session=".length);
      if (token) this.#sessions.delete(token);
      response.writeHead(303, { location: "/auth/login", "cache-control": "no-store", "set-cookie": "preview_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0" });
      response.end(); return true;
    }
    return false;
  }

  reject(request: IncomingMessage, response: ServerResponse) {
    if (new URL(request.url ?? "/", "http://local").pathname.startsWith("/api/")) {
      respond(response, 401, '{"error":"Owner authentication required."}', "application/json; charset=utf-8");
    } else {
      response.writeHead(303, { location: "/auth/login", "cache-control": "no-store" }); response.end();
    }
  }
}
