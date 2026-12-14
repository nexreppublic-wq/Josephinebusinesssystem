import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export type OwnerMetaOwnershipStage = "TOKEN_DEBUG" | "WABA_OWNER" | "PHONE_LIST";
export type OwnerMetaOwnershipOutcome = "PASS" | "FALLBACK" | "FAIL";
export type OwnerMetaOwnershipDiagnostic = {
  stage: OwnerMetaOwnershipStage;
  outcome: OwnerMetaOwnershipOutcome;
  failureCode: string | null;
  httpStatus: number | null;
  metaErrorCode: number | null;
  metaErrorSubcode: number | null;
};

let queue: Promise<unknown> = Promise.resolve();

function safeStatus(value: number | null): number | null {
  return Number.isInteger(value) && value! >= 100 && value! <= 599 ? value : null;
}

function safeMetaCode(value: number | null): number | null {
  return Number.isInteger(value) && value! >= 0 ? value : null;
}

export function safeOwnerMetaOwnershipDiagnostic(input: OwnerMetaOwnershipDiagnostic) {
  const work = queue.then(() => {
    try {
      const root = process.env.NEXREP_DIAGNOSTIC_ROOT;
      if (!root || !isAbsolute(root)) return { saved: false, reason: "TRACE_NOT_CONFIGURED" };
      for (let current = resolve(root);; current = dirname(current)) {
        if (existsSync(current) && lstatSync(current).isSymbolicLink()) {
          return { saved: false, reason: "TRACE_LINK_REJECTED" };
        }
        if (dirname(current) === current) break;
      }
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const path = join(root, "owner-meta-ownership.jsonl");
      if (existsSync(path)) {
        const status = lstatSync(path);
        if (!status.isFile() || status.isSymbolicLink() || status.nlink !== 1) {
          return { saved: false, reason: "TRACE_FILE_REVIEW_REQUIRED" };
        }
        if (status.size >= 1024 ** 2) return { saved: false, reason: "TRACE_CAP_REACHED_EXPORT_BEFORE_CONTINUING" };
        if (status.size) {
          const first = JSON.parse(readFileSync(path, "utf8").split("\n")[0]!);
          if (first.schema !== 1 || first.kind !== "OWNER_META_OWNERSHIP_STAGE") {
            return { saved: false, reason: "TRACE_FILE_REVIEW_REQUIRED" };
          }
        }
      }
      const event = {
        schema: 1,
        kind: "OWNER_META_OWNERSHIP_STAGE",
        at: new Date().toISOString(),
        stage: input.stage,
        outcome: input.outcome,
        failureCode: input.failureCode && /^OWNER_CHANNEL_[A-Z0-9_]{2,80}$/.test(input.failureCode)
          ? input.failureCode : null,
        httpStatus: safeStatus(input.httpStatus),
        metaErrorCode: safeMetaCode(input.metaErrorCode),
        metaErrorSubcode: safeMetaCode(input.metaErrorSubcode),
      };
      const fd = openSync(path, "a", 0o600);
      try { writeSync(fd, `${JSON.stringify(event)}\n`); fsyncSync(fd); }
      finally { closeSync(fd); }
      return { saved: true, reason: "FIXED_METADATA_ONLY" };
    } catch {
      return { saved: false, reason: "TRACE_UNAVAILABLE_PRIMARY_ERROR_PRESERVED" };
    }
  });
  queue = work;
  return work;
}
