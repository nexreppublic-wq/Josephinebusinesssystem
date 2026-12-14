import { runNpmSync } from "./student-process.mjs";
import { ensureStudentActivation } from "./student-license.mjs";

const major = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
if (major !== 24) {
  process.stderr.write(`Node.js 24 LTS is required. Current version: ${process.version}\n`);
  process.exit(1);
}

function technicalMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

process.stdout.write("AI Business System Setup\n\n");
try {
  await ensureStudentActivation();
  process.stdout.write("Student Master setup: installing the pinned dependency tree.\n");
  runNpmSync(["ci"]);
  process.stdout.write("Student Master setup: preparing the independent local database.\n");
  runNpmSync(["run", "db:dev:up"]);
  process.stdout.write("Student Master setup: verifying the database and employee packages.\n");
  runNpmSync(["run", "db:dev:status"]);
  process.stdout.write("\nSETUP COMPLETE\n\n");
  process.stdout.write("Your AI Business System is ready.\n\n");
  process.stdout.write("Next:\n");
  process.stdout.write(process.platform === "win32"
    ? "Double-click START-WINDOWS to open your system.\n"
    : "Run START-MAC.command to open your system.\n");
} catch (error) {
  process.stderr.write("\nAI Business System Setup\n\n");
  process.stderr.write("Setup could not complete.\n\n");
  process.stderr.write("Please keep this window open and ask your AI assistant\n");
  process.stderr.write("to help check the installation error.\n\n");
  process.stderr.write(`Technical error:\n${technicalMessage(error)}\n`);
  process.exitCode = 1;
}
