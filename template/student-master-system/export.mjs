import { createHash, createPublicKey } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const modulePath = fileURLToPath(import.meta.url);
const sourceRoot = resolve(dirname(modulePath), "../..");
const boundaryPath = join(sourceRoot, "template/student-master-system/packaging-boundary.v1.json");
const markerName = ".student-clean-export-root";
const manifestName = ".student-export-manifest.json";
const textExtensions = new Set([".cmd", ".command", ".css", ".html", ".js", ".json", ".md", ".mjs", ".mts", ".sql", ".svg", ".ts", ".txt", ".yaml", ".yml"]);

function portable(path) {
  return path.split(sep).join("/");
}

function matchesPathRule(path, rule) {
  const normalized = portable(path);
  if (rule.endsWith("/**")) {
    const prefix = rule.slice(0, -3);
    return normalized === prefix || normalized.startsWith(`${prefix}/`);
  }
  return normalized === rule;
}

function excluded(path, boundary) {
  return boundary.excludePaths.some((rule) => matchesPathRule(path, rule))
    || boundary.excludeExtensions.includes(extname(path).toLowerCase());
}

async function exists(path) {
  try { await access(path, constants.F_OK); return true; } catch { return false; }
}

async function filesUnder(root) {
  const output = [];
  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Symlinks are not exportable: ${portable(relative(root, absolute))}`);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) output.push(absolute);
    }
  }
  await visit(root);
  return output;
}

async function copyEntry(relativePath, destinationRoot, boundary, copied, inputRoot) {
  const source = join(inputRoot, relativePath);
  if (!(await exists(source))) throw new Error(`Included path does not exist: ${relativePath}`);
  const stat = await lstat(source);
  if (stat.isSymbolicLink()) throw new Error(`Included path cannot be a symlink: ${relativePath}`);
  if (stat.isFile()) {
    if (excluded(relativePath, boundary) || copied.has(relativePath)) return;
    await mkdir(dirname(join(destinationRoot, relativePath)), { recursive: true });
    await copyFile(source, join(destinationRoot, relativePath));
    copied.add(relativePath);
    return;
  }
  const entries = await readdir(source, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    await copyEntry(portable(join(relativePath, entry.name)), destinationRoot, boundary, copied, inputRoot);
  }
}

async function applyOverrides(destinationRoot, boundary, inputRoot) {
  for (const override of boundary.overrides) {
    const source = join(inputRoot, override.source);
    const destination = join(destinationRoot, override.destination);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }
}

async function sanitizeText(destinationRoot, boundary) {
  for (const absolute of await filesUnder(destinationRoot)) {
    const name = basename(absolute);
    if (!textExtensions.has(extname(name).toLowerCase()) && !name.startsWith(".")) continue;
    const path = portable(relative(destinationRoot, absolute));
    if (path === "template/student-master-system/packaging-boundary.v1.json" || path.startsWith("ThirdPartyNotices/")) continue;
    let content = await readFile(absolute, "utf8");
    const original = content;
    for (const rule of boundary.textSanitization) content = content.split(rule.search).join(rule.replacement);
    if (content !== original) await writeFile(absolute, content, "utf8");
  }
}

async function sanitizePackageIdentity(destinationRoot, boundary) {
  const packagePath = join(destinationRoot, "package.json");
  const lockPath = join(destinationRoot, "package-lock.json");
  const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
  Object.assign(packageJson, boundary.packageIdentity);
  await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
  const lock = JSON.parse(await readFile(lockPath, "utf8"));
  lock.name = boundary.packageIdentity.name;
  lock.version = boundary.packageIdentity.version;
  if (lock.packages?.[""]) {
    lock.packages[""].name = boundary.packageIdentity.name;
    lock.packages[""].version = boundary.packageIdentity.version;
  }
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
}

function lineFinding(path, content, pattern, id) {
  const findings = [];
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    pattern.lastIndex = 0;
    if (pattern.test(line)) findings.push({ id, path, line: index + 1 });
  }
  return findings;
}

async function scanExport(exportRoot, boundary) {
  const businessDataFindings = [];
  const brandingFindings = [];
  const pathFindings = [];
  const files = await filesUnder(exportRoot);
  for (const absolute of files) {
    const path = portable(relative(exportRoot, absolute));
    if (excluded(path, boundary)) pathFindings.push({ id: "excluded-path-present", path });
    const name = basename(absolute);
    if (!textExtensions.has(extname(name).toLowerCase()) && !name.startsWith(".")) continue;
    if (path === "template/student-master-system/packaging-boundary.v1.json" || path === manifestName) continue;
    const content = await readFile(absolute, "utf8");
    for (const item of boundary.leakagePolicy.businessDataPatterns) {
      // Third-party attribution must remain verbatim. The esbuild copyright
      // holder's surname happens to match the Owner-name leakage guard.
      if (path.startsWith("ThirdPartyNotices/") && item.id === "owner-specific-name") continue;
      businessDataFindings.push(...lineFinding(path, content, new RegExp(item.pattern, item.flags), item.id));
    }
    for (const item of boundary.leakagePolicy.brandingPatterns) {
      brandingFindings.push(...lineFinding(path, content, new RegExp(item.pattern, item.flags), item.id));
    }
  }

  const dashboard = JSON.parse(await readFile(join(exportRoot, "config/dashboard.config.json"), "utf8"));
  const project = JSON.parse(await readFile(join(exportRoot, "config/project.config.json"), "utf8"));
  const registry = JSON.parse(await readFile(join(exportRoot, "config/agent-registry.json"), "utf8"));
  const seed = await readFile(join(exportRoot, "database/seed/0001_agent_registry.sql"), "utf8");
  const envExamples = [".env.example", ".env.production.example"];
  const nonEmptyEnvironmentValues = [];
  for (const envName of envExamples) {
    if (!(await exists(join(exportRoot, envName)))) continue;
    const content = await readFile(join(exportRoot, envName), "utf8");
    for (const [index, line] of content.split(/\r?\n/).entries()) {
      if (/^\s*(?:#|$)/.test(line)) continue;
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
      if (!match || match[2].trim() !== "") nonEmptyEnvironmentValues.push({ path: envName, line: index + 1 });
    }
  }
  const firstRunFindings = [];
  const licensePolicy = JSON.parse(await readFile(join(exportRoot, "config/student-license.public.json"), "utf8"));
  if (licensePolicy.distribution !== "LICENSED_STUDENT") firstRunFindings.push("student-license-gate-not-required");
  if (JSON.stringify(Object.keys(licensePolicy).sort()) !== JSON.stringify(["authority", "distribution", "issuer", "publicKeys"].sort())) firstRunFindings.push("license-policy-has-unapproved-fields");
  try {
    const authority = new URL(licensePolicy.authority);
    if (authority.protocol !== "https:" || authority.origin !== licensePolicy.authority || authority.username || authority.password || licensePolicy.issuer !== licensePolicy.authority) throw new Error();
  } catch { firstRunFindings.push("license-authority-origin-or-issuer-invalid"); }
  const authorityKeys = licensePolicy.publicKeys && typeof licensePolicy.publicKeys === "object" && !Array.isArray(licensePolicy.publicKeys)
    ? Object.entries(licensePolicy.publicKeys) : [];
  if (authorityKeys.length === 0 || authorityKeys.length > 8) firstRunFindings.push("license-policy-public-key-count-invalid");
  for (const [keyId, encoded] of authorityKeys) {
    try {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(keyId) || typeof encoded !== "string" || encoded.length > 2048
        || !/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n$/.test(encoded)) throw new Error();
      const key = createPublicKey(encoded);
      if (key.asymmetricKeyType !== "ed25519" || key.export({ format: "pem", type: "spki" }).toString() !== encoded) throw new Error();
    } catch { firstRunFindings.push(`license-policy-public-key-invalid:${keyId}`); }
  }
  if (files.some(path => portable(relative(exportRoot, path)).startsWith("apps/licensing-authority/"))) firstRunFindings.push("license-authority-must-not-ship");
  if (dashboard.branding?.companyName !== "Your Company") firstRunFindings.push("dashboard-branding-not-generic");
  if (project.companyBrainStatus !== "NOT_CONFIGURED") firstRunFindings.push("company-brain-status-not-unconfigured");
  if (project.modelApiStatus !== "NOT_CONNECTED") firstRunFindings.push("provider-status-not-disconnected");
  if (project.metaReadStatus !== "NOT_CONNECTED") firstRunFindings.push("meta-status-not-disconnected");
  if (project.metaWriteStatus !== "NOT_CONNECTED") firstRunFindings.push("meta-write-status-not-disconnected");
  if (project.metaCreateStatus !== "NOT_CONNECTED") firstRunFindings.push("meta-create-status-not-disconnected");
  if (project.metaLaunchStatus !== "NOT_CONNECTED") firstRunFindings.push("meta-launch-status-not-disconnected");
  if (project.wabaStatus !== "NOT_CONNECTED") firstRunFindings.push("waba-status-not-disconnected");
  if (project.salesConsultantStatus !== "INSTALLED_NOT_CONFIGURED") firstRunFindings.push("sales-runtime-status-not-truthful");
  if (project.crmStatus !== "EMPTY") firstRunFindings.push("crm-status-not-empty");
  if (project.productionSalesChannelStatus !== "INSTALLED_NOT_CONFIGURED") firstRunFindings.push("sales-production-channel-status-not-truthful");
  const adsRegistry = registry.agents.find((agent) => agent.agentId === "ads-specialist");
  if (adsRegistry?.packageVersion !== "1.0.0" || adsRegistry?.status !== "LIVE") firstRunFindings.push("ads-package-installation-truth-mismatch");
  const salesRegistry = registry.agents.find((agent) => agent.agentId === "sales-consultant");
  if (salesRegistry?.packageVersion !== "0.3.4" || salesRegistry?.status !== "LIVE") firstRunFindings.push("sales-package-installation-truth-mismatch");
  for (const agentId of ["marketing-manager", "brand-ambassador"]) {
    const agent = registry.agents.find((candidate) => candidate.agentId === agentId);
    if (agent?.packageVersion !== "1.0.0" || agent?.status !== "LIVE") firstRunFindings.push(`${agentId}-package-installation-truth-mismatch`);
  }
  const installedAgentIds = new Set(["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"]);
  const unexpectedLiveAgents = registry.agents.filter((agent) => agent.status === "LIVE" && !installedAgentIds.has(agent.agentId));
  if (unexpectedLiveAgents.length) firstRunFindings.push("unexpected-live-agent-installation-state");
  if (!/'ads-specialist',\s*'1\.0\.0',\s*'AI Ads Specialist',\s*'1\.0\.0',\s*'1\.0\.0',\s*'agents\/ads-specialist',\s*'LIVE'/s.test(seed)) {
    firstRunFindings.push("ads-seed-installation-truth-mismatch");
  }
  if (!/'sales-consultant',\s*'1\.0\.0',\s*'AI Sales Consultant',\s*'0\.3\.4',\s*'1\.0\.0',\s*'agents\/sales-consultant',\s*'LIVE'/s.test(seed)) {
    firstRunFindings.push("sales-seed-installation-truth-mismatch");
  }
  for (const agentId of ["marketing-manager", "brand-ambassador"]) {
    const escaped = agentId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!(new RegExp(`'${escaped}',\\s*'1\\.0\\.0',[\\s\\S]*?'agents/${escaped}',\\s*'LIVE'`)).test(seed)) {
      firstRunFindings.push(`${agentId}-seed-installation-truth-mismatch`);
    }
  }
  if (/INSERT\s+INTO\s+(?:company_brains|company_brain_versions|campaigns|customers|meta_performance_snapshots)/i.test(seed)) firstRunFindings.push("production-seed-contains-business-data");
  if (nonEmptyEnvironmentValues.length) firstRunFindings.push("environment-example-contains-value");

  return {
    schemaVersion: "1.0.0",
    status: businessDataFindings.length || pathFindings.length || firstRunFindings.length ? "FAIL" : "PASS",
    businessDataLeakageStatus: businessDataFindings.length ? "FAIL" : "PASS",
    businessDataFindings,
    pathFindings,
    firstRunFindings,
    nonEmptyEnvironmentValues,
    brandingReview: {
      status: brandingFindings.length ? "HUMAN_DECISION_REQUIRED" : "PASS",
      findings: brandingFindings,
    },
    firstRunExpected: {
      companyBrain: "NOT_CONFIGURED",
      provider: "NOT_CONNECTED",
      meta: "NOT_CONNECTED",
      metaWrite: "NOT_CONNECTED",
      metaCreate: "NOT_CONNECTED",
      metaLaunch: "NOT_CONNECTED",
      waba: "NOT_CONNECTED",
      adsPackageInstallation: "LIVE",
      installedEmployeeRuntime: "NOT_CONFIGURED",
      salesPackageInstallation: "LIVE",
      sales: "INSTALLED_NOT_CONFIGURED",
      crm: "EMPTY",
      salesProductionChannel: "INSTALLED_NOT_CONFIGURED",
    },
    filesScanned: files.length,
  };
}

async function sha256(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function payloadEntries(root) {
  const entries = [];
  for (const absolute of await filesUnder(root)) {
    const path = portable(relative(root, absolute));
    if (path === manifestName) continue;
    entries.push({ path, sha256: await sha256(absolute) });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

function fingerprint(entries) {
  return createHash("sha256").update(entries.map((entry) => `${entry.path}\0${entry.sha256}\n`).join("")).digest("hex");
}

function assertSafeDestination(path, inputRoot) {
  const destination = resolve(path);
  if (destination === inputRoot) throw new Error("Export destination cannot be the source repository.");
  if (!/student[ _-]+clean[ _-]+export/i.test(basename(destination))) {
    throw new Error("Export directory name must contain 'student-clean-export'.");
  }
  return destination;
}

async function replaceDestination(staging, destination) {
  if (await exists(destination)) {
    const entries = await readdir(destination);
    if (entries.length && !(await exists(join(destination, markerName)))) {
      throw new Error("Refusing to replace a non-empty directory without the Student Clean Export marker.");
    }
    await rm(destination, { recursive: true, force: true });
  }
  await rename(staging, destination);
}

export async function createStudentCleanExport(outputPath, inputPath = sourceRoot) {
  const inputRoot = resolve(inputPath);
  const destination = assertSafeDestination(outputPath, inputRoot);
  const staging = `${destination}.staging`;
    const boundary = JSON.parse(await readFile(join(inputRoot, "template/student-master-system/packaging-boundary.v1.json"), "utf8"));
    const internalLeakSignatures = join(inputRoot, "docs/internal/STUDENT_EXPORT_PRIVATE_LEAK_SIGNATURES.v1.json");
    if (!(await exists(internalLeakSignatures))) throw new Error("STUDENT_EXPORT_PRIVATE_LEAK_SIGNATURES_REQUIRED");
    const privateRules = JSON.parse(await readFile(internalLeakSignatures, "utf8"));
    if (!Array.isArray(privateRules.businessDataPatterns)) throw new Error("Internal leak signature file is invalid.");
    boundary.leakagePolicy.businessDataPatterns.push(...privateRules.businessDataPatterns);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  try {
    const copied = new Set();
    for (const path of boundary.include) await copyEntry(path, staging, boundary, copied, inputRoot);
    await applyOverrides(staging, boundary, inputRoot);
    await sanitizeText(staging, boundary);
    await sanitizePackageIdentity(staging, boundary);
    await writeFile(join(staging, markerName), "STUDENT_CLEAN_EXPORT_V1\n", "utf8");
    const validation = await scanExport(staging, boundary);
    if (validation.status !== "PASS") throw new Error(`Student export validation failed: ${JSON.stringify(validation)}`);
    const files = await payloadEntries(staging);
    const manifest = {
      schemaVersion: "1.0.0",
      exportId: boundary.exportId,
      boundarySchemaVersion: boundary.schemaVersion,
      fileCount: files.length,
      contentFingerprint: fingerprint(files),
      files,
    };
    await writeFile(join(staging, manifestName), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await replaceDestination(staging, destination);
    return { destination, manifest, validation };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function validateExistingExport(exportPath) {
  const root = resolve(exportPath);
  const boundary = JSON.parse(await readFile(join(root, "template/student-master-system/packaging-boundary.v1.json"), "utf8"));
  const validation = await scanExport(root, boundary);
  const manifest = JSON.parse(await readFile(join(root, manifestName), "utf8"));
  const files = await payloadEntries(root);
  const manifestMatches = manifest.contentFingerprint === fingerprint(files)
    && manifest.fileCount === files.length
    && JSON.stringify(manifest.files) === JSON.stringify(files);
  return { ...validation, manifestStatus: manifestMatches ? "PASS" : "FAIL", status: validation.status === "PASS" && manifestMatches ? "PASS" : "FAIL" };
}

export async function treeDigest(root) {
  const files = await payloadEntries(resolve(root));
  const manifest = await sha256(join(resolve(root), manifestName));
  return fingerprint([...files, { path: manifestName, sha256: manifest }].sort((a, b) => a.path.localeCompare(b.path)));
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (resolve(process.argv[1] ?? "") === modulePath) {
  const output = argument("--output") ?? join(sourceRoot, "dist/student-clean-export-v1");
  createStudentCleanExport(output).then((result) => {
    process.stdout.write(`${JSON.stringify({ status: "PASS", destination: result.destination, contentFingerprint: result.manifest.contentFingerprint, files: result.manifest.fileCount, businessDataLeakage: result.validation.businessDataLeakageStatus, brandingReview: result.validation.brandingReview.status }, null, 2)}\n`);
  }).catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
}
