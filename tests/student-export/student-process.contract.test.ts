import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { resolveBrowserInvocation, resolveNpmInvocation } from "../../student-process.mjs";

const execFileAsync = promisify(execFile);

test("Windows npm execution uses ComSpec and never directly spawns npm.cmd", () => {
  const invocation = resolveNpmInvocation(["run", "db:dev:up"], {
    platform: "win32",
    env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
  });
  assert.equal(invocation.command, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(invocation.args, ["/d", "/s", "/c", "npm.cmd", "run", "db:dev:up"]);
  assert.equal(invocation.shell, false);
  assert.notEqual(invocation.command.toLowerCase(), "npm.cmd");
});

test("native macOS and Linux npm execution remains shell-free", () => {
  for (const platform of ["darwin", "linux"] as const) {
    const invocation = resolveNpmInvocation(["ci"], { platform });
    assert.equal(invocation.command, "npm");
    assert.deepEqual(invocation.args, ["ci"]);
    assert.equal(invocation.shell, false);
  }
});

test("npm process arguments reject shell metacharacters and unsanitized input", () => {
  for (const value of ["ci & whoami", "$(whoami)", "%PATH%", "run|other", "name with spaces", "\"quoted\""]) {
    assert.throws(() => resolveNpmInvocation([value], { platform: "win32" }), /Unsafe npm argument rejected/);
  }
});

test("browser launch accepts only the validated local Dashboard URL", () => {
  const windows = resolveBrowserInvocation("http://127.0.0.1:3000/", {
    platform: "win32",
    env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
  });
  assert.equal(windows.command, "explorer.exe");
  assert.deepEqual(windows.args, ["http://127.0.0.1:3000/"]);
  assert.equal(windows.shell, false);
  const mac = resolveBrowserInvocation("http://127.0.0.1:3000/", { platform: "darwin" });
  assert.deepEqual(mac, { command: "open", args: ["http://127.0.0.1:3000/"], shell: false });
  for (const unsafe of ["https://example.com/", "http://127.0.0.1:3000/path", "http://localhost:3000/", "http://127.0.0.1:3000/?x=1"]) {
    assert.throws(() => resolveBrowserInvocation(unsafe, { platform: "win32" }), /validated local Dashboard URL/);
  }
});

test("SETUP and START use only the shared cross-platform npm execution layer", async () => {
  const setup = await readFile(new URL("../../SETUP.mjs", import.meta.url), "utf8");
  const start = await readFile(new URL("../../START.mjs", import.meta.url), "utf8");
  for (const content of [setup, start]) {
    assert.doesNotMatch(content, /from\s+["']node:child_process["']/);
    assert.doesNotMatch(content, /npm\.cmd/);
  }
  assert.match(setup, /runNpmSync/);
  assert.match(start, /startNpm/);
  const processLayer = await readFile(new URL("../../student-process.mjs", import.meta.url), "utf8");
  assert.match(processLayer, /environment\.ComSpec\s*\|\|\s*["']cmd\.exe["']/);
  assert.match(processLayer, /shell:\s*false/);
});

test("Dashboard startup uses an explicit entrypoint and never depends on argv/file URL path identity", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as {
    scripts: Record<string, string>;
  };
  const entrypoint = await readFile(new URL("../../apps/dashboard/start.ts", import.meta.url), "utf8");
  const server = await readFile(new URL("../../apps/dashboard/server.ts", import.meta.url), "utf8");
  assert.equal(
    packageJson.scripts["dashboard:dev"],
    "node --env-file-if-exists=.env --import tsx apps/dashboard/start.ts",
  );
  assert.match(entrypoint, /import\s+\{\s*startDashboardRuntime\s*\}\s+from\s+["']\.\/server\.js["']/);
  assert.match(entrypoint, /await\s+startDashboardRuntime\(\)/);
  assert.match(server, /export\s+async\s+function\s+startDashboardRuntime\(\)/);
  assert.doesNotMatch(server, /process\.argv\[1\]/);
  assert.doesNotMatch(server, /fileURLToPath\(import\.meta\.url\)/);
});

test("Node 24 performs real npm ci, setup migration, and START from a path with spaces", async () => {
  assert.equal(Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10), 24);
  const root = await mkdtemp(join(tmpdir(), "AI Business System npm fixture "));
  try {
    for (const file of ["SETUP.mjs", "START.mjs", "student-process.mjs", "student-license.mjs"]) {
      await copyFile(new URL(`../../${file}`, import.meta.url), join(root, file));
    }
    await writeFile(join(root, "package.json"), `${JSON.stringify({
      name: "student-helper-fixture",
      version: "1.0.0",
      private: true,
      type: "module",
      scripts: {
        "db:dev:up": "node db-up.mjs",
        "db:dev:status": "node db-status.mjs",
        "dashboard:dev": "node dashboard-smoke.mjs",
      },
    }, null, 2)}\n`, "utf8");
    await writeFile(join(root, "package-lock.json"), `${JSON.stringify({
      name: "student-helper-fixture",
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: { "": { name: "student-helper-fixture", version: "1.0.0" } },
    }, null, 2)}\n`, "utf8");
    await writeFile(join(root, "db-up.mjs"),
      'import { writeFileSync } from "node:fs"; writeFileSync(process.env.SETUP_MARKER, "migration-pass", "utf8");\n', "utf8");
    await writeFile(join(root, "db-status.mjs"),
      'process.stdout.write("database-status-ready\\n");\n', "utf8");
    await writeFile(join(root, "dashboard-smoke.mjs"),
      'import { createServer } from "node:http"; import { writeFileSync } from "node:fs"; const server=createServer((_request,response)=>{response.writeHead(200,{"content-type":"text/plain"});response.end("ready");}); server.listen(Number(process.env.DASHBOARD_PORT),"127.0.0.1",()=>{writeFileSync(process.env.START_MARKER,"start-pass","utf8");setTimeout(()=>server.close(),1500);});\n', "utf8");
    const setupMarker = join(root, "setup-marker.txt");
    const startMarker = join(root, "start-marker.txt");
    const setup = await execFileAsync(process.execPath, [join(root, "SETUP.mjs")], {
      cwd: root,
      env: { ...process.env, SETUP_MARKER: setupMarker },
      windowsHide: true,
    });
    assert.match(setup.stdout, /SETUP COMPLETE/);
    assert.match(setup.stdout, /Your AI Business System is ready\./);
    assert.match(setup.stdout, process.platform === "win32"
      ? /Double-click START-WINDOWS to open your system\./
      : /Run START-MAC\.command to open your system\./);
    assert.equal(await readFile(setupMarker, "utf8"), "migration-pass");
    await mkdir(join(root, "node_modules"), { recursive: true });
    const start = await execFileAsync(process.execPath, [join(root, "START.mjs")], {
      cwd: root,
      env: { ...process.env, NODE_ENV: "test", STUDENT_SKIP_BROWSER_OPEN: "1", DASHBOARD_PORT: "39543", START_MARKER: startMarker },
      windowsHide: true,
    });
    assert.match(start.stdout, /Starting\.\.\./);
    assert.match(start.stdout, /AI BUSINESS SYSTEM IS RUNNING/);
    assert.match(start.stdout, /http:\/\/127\.0\.0\.1:39543\//);
    assert.match(start.stdout, /browser open skipped/i);
    assert.equal(await readFile(startMarker, "utf8"), "start-pass");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("START failure preserves the technical error and beginner guidance", async () => {
  const root = await mkdtemp(join(tmpdir(), "student-start-failure-"));
  try {
    await copyFile(new URL("../../START.mjs", import.meta.url), join(root, "START.mjs"));
    await copyFile(new URL("../../student-license.mjs", import.meta.url), join(root, "student-license.mjs"));
    await copyFile(new URL("../../student-process.mjs", import.meta.url), join(root, "student-process.mjs"));
    await mkdir(join(root, "node_modules"), { recursive: true });
    await writeFile(join(root, "package.json"), `${JSON.stringify({
      name: "start-failure-fixture",
      version: "1.0.0",
      private: true,
      type: "module",
      scripts: {},
    })}\n`, "utf8");
    await assert.rejects(
      () => execFileAsync(process.execPath, [join(root, "START.mjs")], {
        cwd: root,
        env: { ...process.env, NODE_ENV: "test", STUDENT_STARTUP_TIMEOUT_MS: "2000", STUDENT_SKIP_BROWSER_OPEN: "1" },
        windowsHide: true,
      }),
      (error: unknown) => {
        const output = `${String((error as { stdout?: string }).stdout ?? "")}\n${String((error as { stderr?: string }).stderr ?? "")}`;
        assert.match(output, /START FAILED/);
        assert.match(output, /AI Business System could not start\./);
        assert.match(output, /Please keep this window open and ask your AI assistant/);
        assert.match(output, /Technical error:/);
        assert.match(output, /exited before the Dashboard was ready|health check timed out/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("dependency failure ends with beginner guidance and preserves the technical error", async () => {
  const root = await mkdtemp(join(tmpdir(), "student-setup-failure-"));
  try {
    await copyFile(new URL("../../SETUP.mjs", import.meta.url), join(root, "SETUP.mjs"));
    await copyFile(new URL("../../student-license.mjs", import.meta.url), join(root, "student-license.mjs"));
    await copyFile(new URL("../../student-process.mjs", import.meta.url), join(root, "student-process.mjs"));
    await writeFile(join(root, "package.json"), '{"name":"failure-fixture","version":"1.0.0","private":true,"type":"module"}\n', "utf8");
    await assert.rejects(
      () => execFileAsync(process.execPath, [join(root, "SETUP.mjs")], { cwd: root, windowsHide: true }),
      (error: unknown) => {
        const output = `${String((error as { stdout?: string }).stdout ?? "")}\n${String((error as { stderr?: string }).stderr ?? "")}`;
        assert.match(output, /AI Business System Setup/);
        assert.match(output, /Setup could not complete\./);
        assert.match(output, /Please keep this window open and ask your AI assistant/);
        assert.match(output, /Technical error:/);
        assert.match(output, /npm ci exited with status/);
        assert.doesNotMatch(output, /spawnSync npm\.cmd EINVAL/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
