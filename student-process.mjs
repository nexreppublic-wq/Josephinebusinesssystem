import { spawn, spawnSync } from "node:child_process";

const safeNpmArgument = /^[-A-Za-z0-9_./:@+=,]+$/;

function validateNpmArguments(args) {
  if (!Array.isArray(args) || args.length === 0) throw new Error("At least one npm argument is required.");
  for (const value of args) {
    if (typeof value !== "string" || !safeNpmArgument.test(value)) {
      throw new Error(`Unsafe npm argument rejected: ${JSON.stringify(value)}`);
    }
  }
}

export function resolveNpmInvocation(args, options = {}) {
  validateNpmArguments(args);
  const platform = options.platform ?? process.platform;
  const environment = options.env ?? process.env;
  if (platform === "win32") {
    return {
      command: environment.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", "npm.cmd", ...args],
      shell: false,
    };
  }
  return { command: "npm", args: [...args], shell: false };
}

export function runNpmSync(args, options = {}) {
  const environment = options.env ?? process.env;
  const invocation = resolveNpmInvocation(args, { platform: options.platform, env: environment });
  const result = (options.spawnSyncImpl ?? spawnSync)(invocation.command, invocation.args, {
    cwd: options.cwd,
    env: environment,
    shell: invocation.shell,
    stdio: options.stdio ?? "inherit",
    windowsHide: true,
  });
  if (result.error) {
    const error = new Error(`Unable to run npm ${args.join(" ")}: ${result.error.message}`);
    error.cause = result.error;
    error.code = result.error.code;
    throw error;
  }
  if (result.status !== 0) {
    const detail = result.signal ? `signal ${result.signal}` : `status ${result.status ?? "unknown"}`;
    const error = new Error(`npm ${args.join(" ")} exited with ${detail}.`);
    error.exitCode = result.status ?? 1;
    error.signal = result.signal;
    throw error;
  }
  return result;
}

export function startNpm(args, options = {}) {
  const environment = options.env ?? process.env;
  const invocation = resolveNpmInvocation(args, { platform: options.platform, env: environment });
  return (options.spawnImpl ?? spawn)(invocation.command, invocation.args, {
    cwd: options.cwd,
    env: environment,
    shell: invocation.shell,
    stdio: options.stdio ?? "inherit",
    windowsHide: false,
  });
}

function validatedLocalDashboardUrl(value) {
  const url = new URL(value);
  const port = Number(url.port);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/"
    || !Number.isInteger(port) || port < 1 || port > 65535 || url.search || url.hash) {
    throw new Error("Only a validated local Dashboard URL can be opened.");
  }
  return url.href;
}

export function resolveBrowserInvocation(value, options = {}) {
  const url = validatedLocalDashboardUrl(value);
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    return { command: "explorer.exe", args: [url], shell: false };
  }
  if (platform === "darwin") return { command: "open", args: [url], shell: false };
  return { command: "xdg-open", args: [url], shell: false };
}

export async function openDefaultBrowser(value, options = {}) {
  const invocation = resolveBrowserInvocation(value, options);
  const child = (options.spawnImpl ?? spawn)(invocation.command, invocation.args, {
    env: options.env ?? process.env,
    detached: true,
    shell: invocation.shell,
    stdio: "ignore",
    windowsHide: false,
  });
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) => reject(new Error(`Unable to open the default browser: ${error.message}`)));
  });
  child.unref();
}

export function stopChildProcess(child, options = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const platform = options.platform ?? process.platform;
  if (platform === "win32" && Number.isInteger(child.pid)) {
    const result = (options.spawnSyncImpl ?? spawnSync)("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
      shell: false,
      windowsHide: true,
    });
    if (!result.error && result.status === 0) return;
  }
  child.kill("SIGTERM");
}
