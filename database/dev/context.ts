import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PGliteDatabase } from "./pglite-database.js";
import {studentStorageRoot} from "../../core/student-maintenance/data-paths.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
export const developmentDatabaseDirectory = resolve(
  studentStorageRoot(),
  "development-postgres",
);

export async function openDevelopmentDatabase() {
  await mkdir(studentStorageRoot(), { recursive: true });
  return PGliteDatabase.persistent(developmentDatabaseDirectory);
}
