import { accessSync } from "node:fs";
import { openDefaultBrowser, startNpm, stopChildProcess } from "./student-process.mjs";
import { ensureStudentActivation } from "./student-license.mjs";
import { assertStudentUpdateAdmission } from "./student-update-guard.mjs";
import {fileURLToPath} from 'node:url';

await assertStudentUpdateAdmission(fileURLToPath(new URL('./', import.meta.url)));

try { await ensureStudentActivation(); }
catch (error) {
  process.stderr.write(`START FAILED\nActivation required. Please keep this window open and ask your course administrator.\nTechnical error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

try {
  accessSync(new URL("./node_modules", import.meta.url));
} catch {
  process.stderr.write("Setup is not complete. Run the setup helper first.\n");
  process.exit(1);
}

const port = Number(process.env.DASHBOARD_PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write("START FAILED\n\nTechnical error:\nInvalid DASHBOARD_PORT.\n");
  process.exit(1);
}
const dashboardUrl = `http://127.0.0.1:${port}/`;
const startupTimeoutMs = process.env.NODE_ENV === "test" && /^\d{1,5}$/.test(process.env.STUDENT_STARTUP_TIMEOUT_MS ?? "")
  ? Number(process.env.STUDENT_STARTUP_TIMEOUT_MS)
  : 60_000;

function childResult(child) {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function waitForDashboard(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "No HTTP response.";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Dashboard health check timed out after ${Math.ceil(timeoutMs / 1000)} seconds. Last result: ${lastError}`);
}

process.stdout.write("AI Business System\n\nStarting...\n");
const runtime = startNpm(["run", "dashboard:dev"]);
const exited = childResult(runtime);
try {
  await Promise.race([
    waitForDashboard(dashboardUrl, startupTimeoutMs),
    exited.then(({ code, signal }) => {
      const detail = signal ? `signal ${signal}` : `status ${code ?? "unknown"}`;
      throw new Error(`The local runtime exited before the Dashboard was ready (${detail}).`);
    }),
  ]);
  if (process.env.NODE_ENV === "test" && process.env.STUDENT_SKIP_BROWSER_OPEN === "1") {
    process.stdout.write(`Automated test: browser open skipped for ${dashboardUrl}\n`);
  } else {
    await openDefaultBrowser(dashboardUrl);
  }
  process.stdout.write("\nAI BUSINESS SYSTEM IS RUNNING\n\n");
  process.stdout.write(`Dashboard:\n${dashboardUrl}\n\n`);
  process.stdout.write("Keep this window open while using your system.\n");
  process.stdout.write("Close this window or press Ctrl+C to stop the local system.\n");
  const { code, signal } = await exited;
  if (code !== 0) {
    const detail = signal ? `signal ${signal}` : `status ${code ?? "unknown"}`;
    throw new Error(`The local runtime stopped unexpectedly (${detail}).`);
  }
} catch (error) {
  stopChildProcess(runtime);
  process.stderr.write("\nSTART FAILED\n\n");
  process.stderr.write("AI Business System could not start.\n\n");
  process.stderr.write("Please keep this window open and ask your AI assistant\n");
  process.stderr.write("to help check the startup error.\n\n");
  process.stderr.write(`Technical error:\n${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
