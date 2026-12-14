import type { LoadedAgentPackageV1 } from "./agent-package.schema.js";

export class CompanyDataLeakError extends Error {
  constructor(path: string) {
    super(`Company-identifying runtime value found in Agent Package file: ${path}`);
    this.name = "CompanyDataLeakError";
  }
}

export function assertCompanyNeutralPackage(
  agentPackage: LoadedAgentPackageV1,
  companyIdentifyingValues: readonly string[],
): void {
  const values = companyIdentifyingValues
    .map((value) => value.trim().toLocaleLowerCase())
    .filter((value) => value.length >= 4);
  for (const file of Object.values(agentPackage.slots).flat()) {
    const content = file.content.toLocaleLowerCase();
    if (values.some((value) => content.includes(value))) throw new CompanyDataLeakError(file.path);
  }
}
