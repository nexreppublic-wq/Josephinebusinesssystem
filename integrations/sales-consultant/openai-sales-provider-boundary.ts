import { z } from "zod";

import type { LoadedAgentPackageV1 } from "../../core/agent-packages/agent-package.schema.js";
import type { ComposedAgentInstructions } from "../../core/agent-packages/instruction-composer.js";
import {
  loadOpenAIResponsesProviderConfig,
  OpenAIProviderError,
  OpenAIResponsesProviderAdapter,
  type ProviderFetch,
} from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import {
  assertOpenAIStructuredOutputSchema,
} from "../../core/advisory/providers/openai-structured-output-schema.js";
import type { ModelProviderRequest } from "../../core/agent-runtime/providers/model-provider.adapter.js";
import type { ProviderUsageRecordV1 } from "../../core/usage/provider-usage.service.js";
import { SalesUsageAdapter } from "./usage-adapter.js";
import {salesCostMode,salesExecutionTier,projectSalesBrainFacts} from "./sales-cost-policy.js";
import {StudentPersonalizationService} from '../../core/working-preferences/student-personalization.service.js';
import type {
  SalesProviderBoundary,
  SalesProviderDiagnostic,
  SalesProviderTurnEvidence,
} from "./real-provider-contract.js";

const HandoffReasons = [
  "PURCHASE_INTENT", "PAYMENT_QUERY", "DISCOUNT_REQUEST", "SPECIAL_REQUEST", "COMPLAINT_EMOTION",
  "COMPLEX_OBJECTION", "UNCONFIRMED_BUSINESS_FACT", "SPECIAL_COMMITMENT", "HIGH_RISK_DECISION",
  "HUMAN_REQUEST", "SYSTEM_FALLBACK",
] as const;

export const SALES_SEMANTIC_MAX_OUTPUT_TOKENS = 4_096;
export const SALES_REPLY_MAX_OUTPUT_TOKENS = 2_048;

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

const SemanticDecisionSchema = z.object({
  status: z.enum(["ASSESSED", "UNRESOLVED"]),
  coverage: z.enum(["COMPLETE", "PARTIAL", "NONE"]),
  safe_for_automation: z.boolean(),
  reason_code: z.enum(["COVERED_BENIGN_STRUCTURE", "EXISTING_MANDATORY_SIGNAL", "UNCOVERED_SEMANTICS"]),
  evidence_message_ids: z.array(z.string().min(1)).min(1),
  escalation_signals: z.array(z.object({
    reason: z.enum(HandoffReasons), certainty: z.enum(["POSSIBLE", "SUPPORTED"]),
    message_ids: z.array(z.string().min(1)).min(1),
  }).strict()),
}).strict().superRefine((value, context) => {
  if (hasDuplicates(value.evidence_message_ids)) {
    context.addIssue({
      code: "custom",
      path: ["evidence_message_ids"],
      message: "Semantic evidence message IDs must be unique.",
    });
  }
  value.escalation_signals.forEach((signal, index) => {
    if (hasDuplicates(signal.message_ids)) {
      context.addIssue({
        code: "custom",
        path: ["escalation_signals", index, "message_ids"],
        message: "Escalation message IDs must be unique.",
      });
    }
  });
});

function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_SALES_PROVIDER_CONTEXT");
  return value as Record<string, any>;
}

function contextStrings(value: unknown, target = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    if (value.length >= 4) target.add(value);
    return target;
  }
  if (Array.isArray(value)) {
    value.forEach((entry) => contextStrings(entry, target));
    return target;
  }
  if (value && typeof value === "object") {
    Object.values(value).forEach((entry) => contextStrings(entry, target));
  }
  return target;
}

function redactContextFromMessage(message: string | null, context: unknown): string | null {
  if (!message) return null;
  let redacted = message;
  for (const value of [...contextStrings(context)].sort((left, right) => right.length - left.length)) {
    redacted = redacted.split(value).join("[REDACTED_CONTEXT]");
  }
  redacted = redacted.replace(/\s+/g, " ").trim().slice(0, 800);
  return redacted || null;
}

function exactFrozenReply(value: unknown): string {
  const context = object(value);
  const catalog = object(context.catalog);
  const facts = Array.isArray(context.facts) ? context.facts.map(object) : [];
  const question = context.question === null ? null : object(context.question);
  let body: string;
  switch (context.goal) {
    case "WELCOME": body = String(catalog.welcome); break;
    case "CLARIFY_AMBIGUITY": body = String(catalog.clarify); break;
    case "SAFE_CANNOT_CONFIRM": body = String(catalog.cannot_confirm); break;
    case "HANDOFF_ACKNOWLEDGEMENT": body = String(catalog.acknowledgement); break;
    case "ASK_DISCOVERY_QUESTION":
    case "ASK_QUALIFICATION_QUESTION": body = String(question?.text ?? ""); break;
    case "EXPLAIN_OFFER":
    case "ANSWER_CONFIRMED_QUESTION": body = facts.map((fact) => String(fact.text)).join(" "); break;
    case "HANDLE_STANDARD_OBJECTION": body = [String(catalog.objection), ...facts.map((fact) => String(fact.text))].join(" "); break;
    default: throw new Error("UNSUPPORTED_FROZEN_RESPONSE_GOAL");
  }
  const prefix = context.tone === "friendly" ? String(catalog.friendly)
    : context.tone === "consultative" ? String(catalog.consultative) : "";
  const reply = [prefix, body].filter(Boolean).join(" ");
  if (!reply.trim()) throw new Error("EMPTY_FROZEN_RESPONSE");
  return reply;
}

export class OpenAISalesProviderBoundary implements SalesProviderBoundary {
  readonly providerKey = "openai";
  readonly modelKey: string;
  readonly generator;
  readonly semanticSafetyClassifier;
  readonly #records = new Map<string, ProviderUsageRecordV1[]>();
  readonly #diagnostics = new Map<string, SalesProviderDiagnostic[]>();
  #activeTurnId: string | null = null;
  #conversationId: string | null = null;
  #remainingCostUsd = 0;

  constructor(
    readonly agentPackage: LoadedAgentPackageV1,
    readonly instructions: ComposedAgentInstructions,
    readonly usage: SalesUsageAdapter,
    readonly environment: Readonly<Record<string, string | undefined>> = process.env,
    readonly transport?: ProviderFetch,
  ) {
    this.modelKey = loadOpenAIResponsesProviderConfig("sales_provider_preflight", { type: "object" }, environment).modelKey;
    this.generator = Object.freeze({ id: "STUDENT_OPENAI_RESPONSES", generate: (context: unknown) => this.#generateReply(context) });
    this.semanticSafetyClassifier = Object.freeze({ id: "STUDENT_OPENAI_RESPONSES", assess: (input: unknown) => this.#assess(input) });
  }

  beginTurn(turnId: string): void {
    if (this.#activeTurnId !== null) throw new Error("SALES_PROVIDER_TURN_ALREADY_ACTIVE");
    this.#activeTurnId = turnId;
    this.#remainingCostUsd=Number(this.environment.SALES_TASK_COST_LIMIT_USD||"0.15");
    this.#conversationId=null;
    this.#records.set(turnId, []);
    this.#diagnostics.set(turnId, []);
  }

  completeTurn(turnId: string): SalesProviderTurnEvidence {
    if (this.#activeTurnId !== turnId) throw new Error("SALES_PROVIDER_TURN_MISMATCH");
    this.#activeTurnId = null;
    const records = this.#records.get(turnId) ?? [];
    const diagnostics = this.#diagnostics.get(turnId) ?? [];
    this.#records.delete(turnId);
    this.#diagnostics.delete(turnId);
    const models=[...new Set(records.map(record=>record.model))];
    return { provider: this.providerKey, model:models.length===1?models[0]!:models.length?"mixed":"deterministic", callCount: records.length, usage: records, diagnostics };
  }

  #recordDiagnostic(stage: SalesProviderDiagnostic["stage"], error: unknown, context: unknown): void {
    if (!(error instanceof OpenAIProviderError) || !error.transportDiagnostics || !this.#activeTurnId) return;
    const transport = error.transportDiagnostics;
    this.#diagnostics.get(this.#activeTurnId)?.push({
      stage,
      taskId: this.#activeTurnId,
      provider: "openai",
      model: transport.model,
      providerOutputValidated: false,
      failureStage: transport.failureStage,
      httpStatus: transport.httpStatus,
      providerErrorType: transport.providerErrorType,
      providerErrorCode: transport.providerErrorCode,
      providerErrorParam: transport.providerErrorParam,
      providerRequestId: transport.providerRequestId,
      sanitizedProviderMessage: redactContextFromMessage(transport.sanitizedProviderMessage, context),
    });
  }

  async #provider(
    name: string,
    schema: Record<string, unknown>,
    maxOutputTokens: number,
  ): Promise<OpenAIResponsesProviderAdapter> {
    const turnId = this.#activeTurnId;
    if (!turnId) throw new Error("SALES_PROVIDER_TURN_NOT_ACTIVE");
    assertOpenAIStructuredOutputSchema(schema);
    // Complexity never grants permission to switch models. Fresh persisted
    // student selection wins over older global UAT defaults.
    const scoped=await new StudentPersonalizationService(this.usage.database).environment('sales-consultant',this.environment);
    const config = loadOpenAIResponsesProviderConfig(name, schema, scoped);
    return new OpenAIResponsesProviderAdapter({
      ...config,
      maxOutputTokens,
      maxInputTokens:128000,
      maxTaskCostUsd: this.#remainingCostUsd,
      usageExecutionContext: { category: "business", purpose: "sales-bounded-conversation" },
      usageSink: async (record) => {
        await this.usage.record(record);
        this.#records.get(turnId)?.push(record);
        this.#remainingCostUsd=record.estimatedCostUsd===null?0:Math.max(0,this.#remainingCostUsd-record.estimatedCostUsd);
      },
    },this.transport);
  }

  #request(taskType: string, context: unknown): ModelProviderRequest {
    const turnId = this.#activeTurnId;
    if (!turnId) throw new Error("SALES_PROVIDER_TURN_NOT_ACTIVE");
    return {
      agentPackage: this.agentPackage,
      instructions: this.instructions,
      task: { id: turnId, title: "Local non-production Sales conversation", taskType },
      context: context as ModelProviderRequest["context"],
      usageIdentity: { agentId: "sales-consultant", taskId: turnId, campaignId: null,conversationId:this.#conversationId },
    };
  }

  async #assess(raw: unknown): Promise<unknown> {
    const input = object(raw);
    this.#conversationId=typeof input.conversation_id==="string"?input.conversation_id:null;
    const mode=salesCostMode(this.environment);
    const tier=salesExecutionTier(input,mode);
    const messageIds = Array.isArray(input.conversation_context?.messages)
      ? input.conversation_context.messages.map((message: any) => String(message.message_id)) : [];
    const bindResult=(result:unknown)=>({company_id:input.company_id,contact_id:input.contact_id,conversation_id:input.conversation_id,
      message_id:input.message_id,revision:input.revision,source_brain_version:input.source_brain_version,
      primary_intent:input.primary_intent.intent,provider_id:this.semanticSafetyClassifier.id,...SemanticDecisionSchema.parse(result)});
    if(tier.tier==="human"||tier.tier==="deterministic"){
      return bindResult({status:"ASSESSED",coverage:"COMPLETE",safe_for_automation:tier.tier==="deterministic",
        reason_code:tier.tier==="human"?"EXISTING_MANDATORY_SIGNAL":"COVERED_BENIGN_STRUCTURE",
        evidence_message_ids:messageIds,escalation_signals:tier.signals});
    }
    const schema = {
      type: "object", additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["ASSESSED", "UNRESOLVED"] },
        coverage: { type: "string", enum: ["COMPLETE", "PARTIAL", "NONE"] },
        safe_for_automation: { type: "boolean" },
        reason_code: { type: "string", enum: ["COVERED_BENIGN_STRUCTURE", "EXISTING_MANDATORY_SIGNAL", "UNCOVERED_SEMANTICS"] },
        evidence_message_ids: { type: "array", items: { type: "string", enum: messageIds }, minItems: 1 },
        escalation_signals: { type: "array", items: { type: "object", additionalProperties: false,
          properties: { reason: { type: "string", enum: [...HandoffReasons] }, certainty: { type: "string", enum: ["POSSIBLE", "SUPPORTED"] },
            message_ids: { type: "array", items: { type: "string", enum: messageIds }, minItems: 1 } },
          required: ["reason", "certainty", "message_ids"] } },
      },
      required: ["status", "coverage", "safe_for_automation", "reason_code", "evidence_message_ids", "escalation_signals"],
    };
    const provider = await this.#provider("sales_semantic_safety_v1", schema, SALES_SEMANTIC_MAX_OUTPUT_TOKENS);
    // The semantic task needs only relevant facts and explicit unknown markers.
    const company=object(input.company_context??{});
    const facts=Array.isArray(company.facts)?projectSalesBrainFacts(company.facts,input.conversation_context.messages.map((m:any)=>m.text).join(" ")):null;
    const projected=facts?{...input,company_context:{...company,...facts}}:input;
    const instructions = `${this.instructions.content}\n\nSALES SEMANTIC SAFETY TASK: Classify only the supplied bounded conversation. Be conservative. Explicit purchase, payment, discount/price exception, complaint/emotion, complex objection, unknown fact, special commitment, high-risk decision, or Human request requires the matching escalation signal. Do not invent business facts.`;
    let rawResult: unknown;
    try {
      rawResult = await provider.generateStructured({ ...this.#request("sales-semantic-safety", projected), instructions: { ...this.instructions, content: instructions+" Omitted facts are UNKNOWN, never affirmative evidence." } });
    } catch (error) {
      this.#recordDiagnostic("sales_semantic_safety_v1", error, input);
      throw error;
    }
    const result = SemanticDecisionSchema.parse(rawResult);
    if(result.safe_for_automation&&(result.status!=="ASSESSED"||result.coverage!=="COMPLETE"||result.escalation_signals.length))throw new Error("SALES_SEMANTIC_INCONSISTENT");
    if([...result.evidence_message_ids,...result.escalation_signals.flatMap(s=>s.message_ids)].some(id=>!messageIds.includes(id)))throw new Error("SALES_SEMANTIC_EVIDENCE_INVALID");
    return {
      company_id: input.company_id, contact_id: input.contact_id, conversation_id: input.conversation_id,
      message_id: input.message_id, revision: input.revision, source_brain_version: input.source_brain_version,
      primary_intent: input.primary_intent.intent, provider_id: this.semanticSafetyClassifier.id, ...result,
    };
  }

  async #generateReply(context: unknown): Promise<unknown> {
    const exactReply = exactFrozenReply(context);
    // Frozen Core has already authorized exactly this text. Calling a model to
    // return a one-value enum buys no additional language or business judgment.
    return {provider_id:this.generator.id,text:exactReply};
  }
}
