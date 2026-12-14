import { fileURLToPath } from "node:url";
import type { ApplicationDatabase } from "../../database/database.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { EmployeeRuntimeProjectionBindingGate } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import type { PortableCompanyBrainRoleProjection } from "../../core/company-brain/projection/portable-company-brain-role-projection.service.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";

export class SalesIntegrationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "SalesIntegrationError";
  }
}

export interface SalesStudentReadiness {
  package: "INSTALLED";
  packageVersion: "0.3.4";
  registry: "LIVE";
  sourceRelease: "FINAL_MASTER_FROZEN";
  runtime: "NOT_CONFIGURED";
  readiness: "WAITING_FOR_REQUIREMENTS";
  companyBrain: "ACTIVE" | "WAITING_FOR_IMPORT";
  provider: "CONNECTED" | "NOT_CONNECTED";
  persistence: "CONNECTED";
  humanHandoff: "AVAILABLE_WITH_APPROVAL";
  followUp: "AVAILABLE_LOCAL_CORE";
  usageCost: "CENTRAL_LEDGER_AVAILABLE";
  channels: {
    localPreview: "AVAILABLE";
    mockWhatsApp: "TEST_ONLY";
    waba: "NOT_CONNECTED_NOT_IMPLEMENTED";
    crm: "NOT_CONNECTED_NOT_IMPLEMENTED";
    production: "NOT_IMPLEMENTED";
  };
  unmetRequirements: string[];
}

export class SalesStudentRuntimeAdapter {
  readonly #root = fileURLToPath(new URL("../../", import.meta.url));

  constructor(
    private readonly database: ApplicationDatabase,
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  async bindCompanyBrain(
    companyId: string,
    presentedProjection?: PortableCompanyBrainRoleProjection,
  ) {
    return new EmployeeRuntimeProjectionBindingGate(this.database).bind(
      "sales-consultant",
      companyId,
      presentedProjection,
    );
  }

  async readiness(): Promise<SalesStudentReadiness> {
    const loaded = await new AgentPackageLoader(this.#root).load("agents/sales-consultant");
    if (!loaded.readyForRuntime || loaded.manifest.packageVersion !== "0.3.1") {
      throw new SalesIntegrationError("SALES_PACKAGE_INVALID", "Sales v0.3.1 standard Agent Package is not runtime-ready.");
    }
    const registry = (await this.database.query<{ packageVersion: string; status: string }>(
      `SELECT package_version AS "packageVersion", status FROM agent_registry WHERE agent_id='sales-consultant'`,
    )).rows[0];
    if (registry?.status !== "LIVE" || registry.packageVersion !== "0.3.4") {
      throw new SalesIntegrationError("SALES_REGISTRY_MISMATCH", "Sales Registry is not synchronized to v0.3.4.");
    }
    const brain = await resolveAuthoritativeActiveCompanyBrain(this.database);
    const providerConnected = Boolean(
      this.environment.AI_PROVIDER_API_KEY?.trim() || this.environment.OPENAI_API_KEY?.trim(),
    );
    const unmetRequirements = [
      ...(brain ? [] : ["company_brain_import"]),
      ...(providerConnected ? [] : ["provider_connection"]),
      "production_channel_implementation",
    ];
    return {
      package: "INSTALLED",
      packageVersion: "0.3.4",
      registry: "LIVE",
      sourceRelease: "FINAL_MASTER_FROZEN",
      runtime: "NOT_CONFIGURED",
      readiness: "WAITING_FOR_REQUIREMENTS",
      companyBrain: brain ? "ACTIVE" : "WAITING_FOR_IMPORT",
      provider: providerConnected ? "CONNECTED" : "NOT_CONNECTED",
      persistence: "CONNECTED",
      humanHandoff: "AVAILABLE_WITH_APPROVAL",
      followUp: "AVAILABLE_LOCAL_CORE",
      usageCost: "CENTRAL_LEDGER_AVAILABLE",
      channels: {
        localPreview: "AVAILABLE",
        mockWhatsApp: "TEST_ONLY",
        waba: "NOT_CONNECTED_NOT_IMPLEMENTED",
        crm: "NOT_CONNECTED_NOT_IMPLEMENTED",
        production: "NOT_IMPLEMENTED",
      },
      unmetRequirements,
    };
  }
}
