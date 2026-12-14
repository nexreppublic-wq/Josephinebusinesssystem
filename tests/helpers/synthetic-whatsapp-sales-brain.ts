import { randomUUID } from "node:crypto";

import type { ApplicationDatabase } from "../../database/database.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "./portable-company-brain-lifecycle.js";

// A synthetic Company Brain for the WhatsApp sales tests: the same module structure as a Portal export,
// with made-up course answers (no real business data). Every answer is a confirmed HUMAN_ANSWER.
type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue,
  knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find(candidate => candidate.moduleId === moduleId);
  if (!module) throw new Error(`SYNTHETIC_BRAIN_MODULE_MISSING:${moduleId}`);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "zh", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find(candidate => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

export function prepareSyntheticWhatsAppSalesBrain(value: PortableCompanyBrainPackageV1) {
  const brain = value as MutablePackage;
  upsert(brain, "foundation", "business_intro", "合成测试用的 AI 课程工作室，只用于离线测试。");
  upsert(brain, "products", "main_offer", "AI Growth Workshop（Level 1）合成入门课程");
  upsert(brain, "products", "offer_summary", "AI Growth Workshop（Level 1）是 3 小时的入门实作课程，不需要编程基础，零基础的人也适合参加。");
  upsert(brain, "products", "offer_includes", ["AI Growth Workshop（Level 1）：零基础入门实作，不需要编程基础"]);
  upsert(brain, "products", "availability", "每周六 10:00–13:00（合成班次）", "operating");
  upsert(brain, "faq", "top_faq", ["需要编程基础吗？｜不需要，AI Growth Workshop（Level 1）适合零基础的人。",
    "零基础可以参加吗？｜可以，这门课程适合零基础学习者。"]);
  upsert(brain, "pricing", "currency", "MYR");
  upsert(brain, "pricing", "price", "AI Growth Workshop（Level 1）：RM49 / 3 小时（合成价格）");
  upsert(brain, "sales", "qualified_lead", "已说明想上的课程与日期");
  upsert(brain, "sales", "unqualified_lead", "还不清楚想上哪一门课程");
  upsert(brain, "emp_sales", "s_qualification", ["已说明课程需求", "已说明偏好日期"]);
  upsert(brain, "emp_sales", "s_handoff", "付款、折扣、投诉与只有负责人能决定的事项，都要转给真人。");
  upsert(brain, "emp_ads", "a_conversion_event", "报名所选日期的课程");
  upsert(brain, "pricing", "promotion", "目前没有合成促销活动", "operating");
}

/** Imports, reviews and activates the synthetic sales brain for a new company; returns its companyId. */
export async function activateSyntheticWhatsAppSalesBrain(database: ApplicationDatabase): Promise<string> {
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepareSyntheticWhatsAppSalesBrain,
    now: "2026-10-27T03:00:00.000Z", businessName: "Synthetic AI Studio" });
  return companyId;
}
