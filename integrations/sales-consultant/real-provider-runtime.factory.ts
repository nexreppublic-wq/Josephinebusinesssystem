import { fileURLToPath } from "node:url";

import type { ApplicationDatabase } from "../../database/database.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { AgentInstructionComposer } from "../../core/agent-packages/instruction-composer.js";
import { OpenAISalesProviderBoundary } from "./openai-sales-provider-boundary.js";
import { SalesStudentLocalRealProviderRuntime } from "./student-local-real-provider-runtime.js";
import { SalesUsageAdapter } from "./usage-adapter.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

export async function createSalesStudentRealProviderRuntime(input: {
  database: ApplicationDatabase;
  companyId: string;
  environment?: NodeJS.ProcessEnv;
  clock?: () => string;
  idFactory?: () => string;
  semanticTurnScope?: "CONVERSATION" | "CURRENT_MESSAGE_ONLY";
}): Promise<SalesStudentLocalRealProviderRuntime> {
  const environment = input.environment ?? process.env;
  const credential = environment.AI_PROVIDER_API_KEY?.trim() || environment.OPENAI_API_KEY?.trim();
  if (!credential) throw new Error("PROVIDER_REQUIREMENT_MISSING");
  const packageLoader = new AgentPackageLoader(projectRoot, [credential]);
  const agentPackage = await packageLoader.load("agents/sales-consultant");
  if (!agentPackage.readyForRuntime || agentPackage.manifest.packageVersion !== "0.3.1") {
    throw new Error("SALES_PACKAGE_INVALID");
  }
  const instructions = new AgentInstructionComposer().compose(agentPackage);
  const provider = new OpenAISalesProviderBoundary(
    agentPackage,
    instructions,
    new SalesUsageAdapter(input.database),
    environment,
  );
  return SalesStudentLocalRealProviderRuntime.create({
    database: input.database,
    companyId: input.companyId,
    provider,
    environment,
    sensitiveValues: [credential],
    ...(input.clock ? { clock: input.clock } : {}),
    ...(input.idFactory ? { idFactory: input.idFactory } : {}),
    ...(input.semanticTurnScope ? { semanticTurnScope: input.semanticTurnScope } : {}),
  });
}
