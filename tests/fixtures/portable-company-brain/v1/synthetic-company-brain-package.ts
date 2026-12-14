import { digestPortableCompanyBrainPackage } from "../../../../schemas/company-brain/portable/v1/canonical-json.js";
import type {
  PortableCompanyBrainPackageV1,
  PortableJsonValue,
} from "../../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";

type SyntheticModuleSpec = {
  code: string;
  moduleId: string;
  employeeRelevance: "common" | "marketing" | "brand" | "ads" | "sales";
  questionId: string;
  knowledgeType?: "long_term" | "operating";
  value: PortableJsonValue;
};

const SYNTHETIC_MODULES: SyntheticModuleSpec[] = [
  { code: "CB 01", moduleId: "foundation", employeeRelevance: "common", questionId: "business_name", value: "SYNTHETIC_BUSINESS" },
  { code: "CB 02", moduleId: "model", employeeRelevance: "common", questionId: "buyer_type", value: ["SYNTHETIC_BUYER"] },
  { code: "CB 03", moduleId: "products", employeeRelevance: "common", questionId: "main_offer", value: "SYNTHETIC_OFFER" },
  { code: "CB 04", moduleId: "pricing", employeeRelevance: "common", questionId: "currency", value: "USD" },
  { code: "CB 05", moduleId: "customers", employeeRelevance: "common", questionId: "primary_customer", value: "SYNTHETIC_CUSTOMER" },
  { code: "CB 06", moduleId: "needs", employeeRelevance: "common", questionId: "customer_problem", value: ["SYNTHETIC_NEED"] },
  { code: "CB 07", moduleId: "positioning", employeeRelevance: "common", questionId: "positioning_statement", value: "SYNTHETIC_POSITIONING" },
  { code: "CB 08", moduleId: "brand", employeeRelevance: "common", questionId: "brand_voice", value: "SYNTHETIC_BRAND_VOICE" },
  { code: "CB 09", moduleId: "marketing", employeeRelevance: "common", questionId: "marketing_goal", knowledgeType: "operating", value: "SYNTHETIC_MARKETING_GOAL" },
  { code: "CB 10", moduleId: "ads", employeeRelevance: "common", questionId: "run_ads", knowledgeType: "operating", value: true },
  { code: "CB 11", moduleId: "sales", employeeRelevance: "common", questionId: "sales_steps", value: ["Discover", "Qualify", "Recommend", "Confirm"] },
  { code: "CB 12", moduleId: "faq", employeeRelevance: "common", questionId: "top_faq", value: [{ question: "SYNTHETIC_QUESTION", answer: "SYNTHETIC_ANSWER" }] },
  { code: "CB 13", moduleId: "journey", employeeRelevance: "common", questionId: "entry_points", value: ["SYNTHETIC_ENTRY_POINT"] },
  { code: "CB 14", moduleId: "operations", employeeRelevance: "common", questionId: "key_sop", value: ["SYNTHETIC_OPERATING_RULE"] },
  { code: "CB 15", moduleId: "permissions", employeeRelevance: "common", questionId: "ai_can_do", value: ["SYNTHETIC_ALLOWED_ACTION"] },
  { code: "CB 16", moduleId: "claims", employeeRelevance: "common", questionId: "approved_claims", value: ["SYNTHETIC_APPROVED_CLAIM"] },
  { code: "CB-M", moduleId: "emp_marketing", employeeRelevance: "marketing", questionId: "m_primary_kpi", knowledgeType: "operating", value: "SYNTHETIC_MARKETING_KPI" },
  { code: "CB-B", moduleId: "emp_brand", employeeRelevance: "brand", questionId: "b_persona", value: "SYNTHETIC_BRAND_PERSONA" },
  { code: "CB-A", moduleId: "emp_ads", employeeRelevance: "ads", questionId: "a_conversion_event", knowledgeType: "operating", value: "SYNTHETIC_CONVERSION_EVENT" },
  { code: "CB-S", moduleId: "emp_sales", employeeRelevance: "sales", questionId: "s_qualification", value: ["Clear need", "Suitable delivery window"] },
];

export function createSyntheticCompanyBrainFixture(options: {
  companyId?: string;
  packageId?: string;
  confirmedAt?: string;
} = {}): PortableCompanyBrainPackageV1 {
  const value: PortableCompanyBrainPackageV1 = {
    contractVersion: "1.0.0",
    producerSchemaVersion: "1.1",
    brainRevision: "1",
    companyId: options.companyId ?? "20000000-0000-4000-8000-000000000002",
    packageId: options.packageId ?? "10000000-0000-4000-8000-000000000001",
    language: "en",
    subjectType: "business",
    status: "HUMAN_CONFIRMED",
    confirmedAt: options.confirmedAt ?? "2030-01-01T00:00:00.000Z",
    enabledEmployees: { marketing: true, brand: true, ads: true, sales: true },
    modules: SYNTHETIC_MODULES.map((module) => ({
      code: module.code,
      moduleId: module.moduleId,
      title: `SYNTHETIC_MODULE_${module.moduleId.toUpperCase()}`,
      employeeRelevance: module.employeeRelevance,
      enabled: true,
      answers: [{
        questionId: module.questionId,
        question: `SYNTHETIC_QUESTION_${module.moduleId.toUpperCase()}_${module.questionId.toUpperCase()}`,
        tier: "core",
        required: true,
        knowledgeType: module.knowledgeType ?? "long_term",
        originalLanguage: "en",
        originalAnswer: structuredClone(module.value),
        structuredAnswer: structuredClone(module.value),
        verification: "HUMAN_ANSWER",
      }],
    })),
    permissions: {
      askHuman: "SYNTHETIC_ASK_HUMAN_POLICY",
      humanApproval: "SYNTHETIC_HUMAN_APPROVAL_POLICY",
      privateInformation: "SYNTHETIC_PRIVATE_INFORMATION_POLICY",
    },
    employeeReadiness: { marketing: "READY", brand: "READY", ads: "READY", sales: "READY" },
    verification: { humanConfirmed: true, coreCompletion: 100, confirmedBy: "SYNTHETIC_TEST_OWNER" },
    secretsIncluded: false,
    integrity: {
      algorithm: "SHA-256",
      canonicalization: "RFC8785-JCS",
      digestCoverage: "TOP_LEVEL_EXCLUDING_INTEGRITY",
      digest: "0".repeat(64),
    },
  };
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}
