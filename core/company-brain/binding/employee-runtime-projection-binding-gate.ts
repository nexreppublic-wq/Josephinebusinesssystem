import { createHash } from "node:crypto";

import salesFactSpecification from "../../../schemas/company-brain/portable/v1/sales-fact-mapping-spec.v1.json" with { type: "json" };
import type { ApplicationDatabase } from "../../../database/database.js";
import { canonicalizeJson } from "../../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableJsonValue } from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import {
  PortableCompanyBrainRoleProjectionError,
  PortableCompanyBrainRoleProjectionService,
  type PortableCompanyBrainProjectionRole,
  type PortableCompanyBrainRoleProjection,
} from "../projection/portable-company-brain-role-projection.service.js";

export type BoundEmployeeId = "marketing-manager" | "brand-ambassador" | "ads-specialist" | "sales-consultant";

export type EmployeeRuntimeProjectionBinding = {
  bindingGateVersion: "1.0.0";
  agentId: BoundEmployeeId;
  role: PortableCompanyBrainProjectionRole;
  companyBrain: {
    companyId: string;
    runtimeVersion: number;
    activeBrainVersionId: string;
    activeBrainDigest: string;
    packageId: string;
    packageDigest: string;
    brainRevision: string;
    contractVersion: "1.0.0";
  };
  projectionDigest: string;
  projection: PortableCompanyBrainRoleProjection;
  bindingDigest: string;
};

export type EmployeeRuntimeProjectionBindingErrorCode =
  | "WAITING_FOR_ACTIVE_BRAIN"
  | "UNSUPPORTED_EMPLOYEE"
  | "ROLE_MISMATCH"
  | "ACTIVE_BINDING_MISMATCH"
  | "PROJECTION_DIGEST_MISMATCH"
  | "SOURCE_REFERENCE_MISMATCH"
  | "RESTRICTED_BOUNDARY_INVALID"
  | "CROSS_ROLE_LEAKAGE"
  | "SALES_CONFIGURATION_GAP";

export class EmployeeRuntimeProjectionBindingError extends Error {
  constructor(readonly code: EmployeeRuntimeProjectionBindingErrorCode, message: string) {
    super(message);
    this.name = "EmployeeRuntimeProjectionBindingError";
  }
}

const roleByAgent: Record<BoundEmployeeId, PortableCompanyBrainProjectionRole> = {
  "marketing-manager": "marketing",
  "brand-ambassador": "brand",
  "ads-specialist": "ads",
  "sales-consultant": "sales",
};

const requiredSalesFacts = new Set(
  salesFactSpecification.facts
    .filter((fact) => fact.requiredForReadiness)
    .map((fact) => fact.factType),
);
const frozenSalesFacts = new Set(salesFactSpecification.facts.map((fact) => fact.factType));

function digest(value: PortableJsonValue): string {
  return createHash("sha256").update(canonicalizeJson(value), "utf8").digest("hex");
}

function projectionDigest(projection: PortableCompanyBrainRoleProjection): string {
  const { projectionDigest: _declared, ...covered } = projection;
  return digest(covered as unknown as PortableJsonValue);
}

function sameBinding(
  left: PortableCompanyBrainRoleProjection["binding"],
  right: PortableCompanyBrainRoleProjection["binding"],
): boolean {
  return canonicalizeJson(left as unknown as PortableJsonValue)
    === canonicalizeJson(right as unknown as PortableJsonValue);
}

function assertSourceBinding(projection: PortableCompanyBrainRoleProjection): void {
  const expected = projection.binding;
  const sources = [
    ...projection.knowledge.map((item) => item.source),
    ...projection.restrictedBoundaries.map((item) => item.source),
    ...(projection.salesFacts ?? []).flatMap((fact) => fact.sourceReferences),
  ];
  for (const source of sources) {
    if (source.companyId !== expected.companyId || source.packageId !== expected.packageId
      || source.packageDigest !== expected.packageDigest || source.brainRevision !== expected.brainRevision
      || source.contractVersion !== expected.contractVersion || source.runtimeVersion !== expected.runtimeVersion
      || source.activeBrainVersionId !== expected.activeBrainVersionId
      || source.activeBrainDigest !== expected.activeBrainDigest
      || source.sourceRef !== `${source.moduleId}.${source.questionId}`) {
      throw new EmployeeRuntimeProjectionBindingError(
        "SOURCE_REFERENCE_MISMATCH",
        "A projected knowledge source does not bind to the exact ACTIVE Company Brain.",
      );
    }
  }
}

function assertRestrictedBoundaries(projection: PortableCompanyBrainRoleProjection): void {
  for (const boundary of projection.restrictedBoundaries) {
    if (boundary.valueOmitted !== true || "structuredValue" in boundary.source
      || !["DATA_CLASSIFICATION_BOUNDARY", "EXTERNAL_CONFIGURATION_BOUNDARY", "RESTRICTED_KNOWLEDGE_BOUNDARY"].includes(boundary.boundaryRule)) {
      throw new EmployeeRuntimeProjectionBindingError(
        "RESTRICTED_BOUNDARY_INVALID",
        "Restricted knowledge must expose only an approved boundary marker and source metadata.",
      );
    }
  }
}

function assertSalesFacts(projection: PortableCompanyBrainRoleProjection): void {
  if (projection.role !== "sales") {
    if (projection.salesFacts !== undefined || projection.salesConfigurationGaps !== undefined) {
      throw new EmployeeRuntimeProjectionBindingError("CROSS_ROLE_LEAKAGE", "Only Sales may receive Frozen Sales Facts.");
    }
    return;
  }
  const facts = projection.salesFacts ?? [];
  const names = facts.map((fact) => fact.factType);
  if (new Set(names).size !== names.length || names.some((name) => !frozenSalesFacts.has(name))) {
    throw new EmployeeRuntimeProjectionBindingError("CROSS_ROLE_LEAKAGE", "Sales projection contains a non-Frozen or duplicate Sales Fact.");
  }
  const gaps = new Set(projection.salesConfigurationGaps ?? []);
  for (const required of requiredSalesFacts) {
    const fact = facts.find((candidate) => candidate.factType === required);
    if (!fact || fact.state === "CONFIGURATION_GAP" || gaps.has(required)) {
      throw new EmployeeRuntimeProjectionBindingError(
        "SALES_CONFIGURATION_GAP",
        `Sales required fact is not runtime-bindable: ${required}.`,
      );
    }
  }
}

export class EmployeeRuntimeProjectionBindingGate {
  readonly #projections: PortableCompanyBrainRoleProjectionService;

  constructor(
    readonly database: ApplicationDatabase,
    sensitiveValues: readonly string[] = [],
  ) {
    this.#projections = new PortableCompanyBrainRoleProjectionService(database, sensitiveValues);
  }

  async bind(
    agentId: string,
    companyId: string,
    presentedProjection?: PortableCompanyBrainRoleProjection,
  ): Promise<EmployeeRuntimeProjectionBinding> {
    if (!(agentId in roleByAgent)) {
      throw new EmployeeRuntimeProjectionBindingError("UNSUPPORTED_EMPLOYEE", "Employee does not have a Frozen Role Projection binding.");
    }
    const boundAgent = agentId as BoundEmployeeId;
    const role = roleByAgent[boundAgent];
    let current: PortableCompanyBrainRoleProjection;
    try {
      current = (await this.#projections.project(companyId))[role];
    } catch (error) {
      if (error instanceof PortableCompanyBrainRoleProjectionError && error.code === "WAITING_FOR_ACTIVE_BRAIN") {
        throw new EmployeeRuntimeProjectionBindingError("WAITING_FOR_ACTIVE_BRAIN", error.message);
      }
      throw error;
    }
    const projection = presentedProjection ?? current;
    if (projection.role !== role || projection.employeeId !== boundAgent) {
      throw new EmployeeRuntimeProjectionBindingError("ROLE_MISMATCH", "Employee and Role Projection do not match.");
    }
    if (!sameBinding(projection.binding, current.binding)) {
      throw new EmployeeRuntimeProjectionBindingError(
        "ACTIVE_BINDING_MISMATCH",
        "Projection does not bind to the current exact ACTIVE Company Brain.",
      );
    }
    if (projectionDigest(projection) !== projection.projectionDigest) {
      throw new EmployeeRuntimeProjectionBindingError("PROJECTION_DIGEST_MISMATCH", "Projection digest does not match its canonical content.");
    }
    assertSourceBinding(projection);
    assertRestrictedBoundaries(projection);
    assertSalesFacts(projection);
    if (canonicalizeJson(projection as unknown as PortableJsonValue)
      !== canonicalizeJson(current as unknown as PortableJsonValue)) {
      throw new EmployeeRuntimeProjectionBindingError(
        "CROSS_ROLE_LEAKAGE",
        "Projection differs from the exact deterministic current-role output.",
      );
    }

    const base = {
      bindingGateVersion: "1.0.0" as const,
      agentId: boundAgent,
      role,
      companyBrain: {
        companyId: current.binding.companyId,
        runtimeVersion: current.binding.runtimeVersion,
        activeBrainVersionId: current.binding.activeBrainVersionId,
        activeBrainDigest: current.binding.activeBrainDigest,
        packageId: current.binding.packageId,
        packageDigest: current.binding.packageDigest,
        brainRevision: current.binding.brainRevision,
        contractVersion: current.binding.contractVersion,
      },
      projectionDigest: current.projectionDigest,
      projection: current,
    };
    return { ...base, bindingDigest: digest(base as unknown as PortableJsonValue) };
  }
}
