import { ensureStudentActivation } from "./student-license.mjs";
try { await ensureStudentActivation({ manage: true }); }
catch (error) {
  process.stderr.write(`Activation could not complete. Keep this window open and contact your course administrator.\nTechnical error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
