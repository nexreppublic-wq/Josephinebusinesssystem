/** Read-only three-way planning; never opens files, copies, deletes, starts or migrates. */
export interface ReleaseFile { path: string; sha256: string }
export interface ReleaseInventory { releaseId: string; contractVersion: string; migrations: readonly string[]; files: readonly ReleaseFile[] }
const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
function index(files: readonly ReleaseFile[]) {
  const result = new Map<string, string>(), keys = new Set<string>();
  for (const file of files) {
    const parts = file.path.split("/");
    if (!file.path || file.path.includes("\\") || file.path.includes(":") || parts.some(p=>!p||p==="."||p===".."||/[.\s]$/.test(p)||reserved.test(p))
      || /[\x00-\x1f*?"<>|]/.test(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256) || keys.has(file.path.toLowerCase())) {
      throw new Error("INVALID_RELEASE_INVENTORY");
    }
    keys.add(file.path.toLowerCase()); result.set(file.path,file.sha256);
  }
  return result;
}
export function isStudentOwnedPath(path: string) {
  return /^(config|storage|database\/runtime|data|crm|approvals|brain|employee-memory|student-personalization|credentials|custom|extensions|student-extensions|uploads|backups|node_modules|\.git|license-profile)(\/|$)/i.test(path)
    || /^apps\/dashboard\/public\/student(\/|$)/i.test(path)
    || /(^|\/)(\.env(?:\..*)?|installation\.json|license\.json|vault\.key)$/i.test(path);
}
export function planStudentUpgrade(input: {
  baseline: ReleaseInventory; target: ReleaseInventory; local: readonly ReleaseFile[];
  platform: "desktop" | "railway";
}) {
  if (!input.baseline.releaseId || !input.target.releaseId || !["desktop","railway"].includes(input.platform)) throw new Error("INVALID_RELEASE_ID");
  const base = index(input.baseline.files), target = index(input.target.files), local = index(input.local);
  const spellings = new Map<string,string>();
  for (const path of [...base.keys(),...target.keys(),...local.keys()]) {
    const previous = spellings.get(path.toLowerCase());
    if (previous && previous !== path) throw new Error("AMBIGUOUS_CASE_PATH");
    spellings.set(path.toLowerCase(),path);
  }
  const blockers: string[] = [];
  if (input.baseline.contractVersion !== input.target.contractVersion) blockers.push("CONTRACT_REVIEW_REQUIRED");
  if (JSON.stringify(input.baseline.migrations) !== JSON.stringify(input.target.migrations)) blockers.push("MIGRATION_REVIEW_REQUIRED");
  const files = [...new Set([...base.keys(),...target.keys(),...local.keys()])].sort().map(path=>{
    const old = base.get(path), next = target.get(path), current = local.get(path);
    let action: "PRESERVE"|"UNCHANGED"|"ADD"|"REPLACE"|"CONFLICT"|"REMOVAL_REVIEW";
    if (isStudentOwnedPath(path) || (!old && !next)) action = "PRESERVE";
    else if (old && !next) action = "REMOVAL_REVIEW";
    else if (current === next) action = "UNCHANGED";
    else if (!old && !current) action = "ADD";
    else if (old && current === old) action = "REPLACE";
    else action = "CONFLICT";
    if (action === "CONFLICT" || action === "REMOVAL_REVIEW") blockers.push(`${action}:${path}`);
    return {path,action};
  });
  return {status: blockers.length ? "BLOCKED" as const : "PLAN_ONLY" as const,
    platform:input.platform,from:input.baseline.releaseId,to:input.target.releaseId,files,blockers,
    requiresStoppedWriter:true,requiresVerifiedBackup:true,requiresHumanApproval:true,applyImplemented:false,
    ...(input.platform === "railway" ? {requiresSameProjectEnvironmentServiceVolume:true} : {requiresSamePrivateLicenseProfile:true})};
}
