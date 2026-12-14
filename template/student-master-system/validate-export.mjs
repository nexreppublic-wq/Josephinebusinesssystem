import { resolve } from "node:path";
import { validateExistingExport } from "./export.mjs";

const target = process.argv[2];
if (!target) {
  process.stderr.write("Usage: npm run student:export:validate -- <student-clean-export-directory>\n");
  process.exitCode = 1;
} else {
  validateExistingExport(resolve(target)).then((result) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status !== "PASS") process.exitCode = 1;
  }).catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
}
