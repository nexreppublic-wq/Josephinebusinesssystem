import { z } from "zod";
import { randomUUID } from "node:crypto";
import { assertCloudLicenseReady } from "../../../student-license.mjs";
import {createHash} from 'node:crypto';
import {classifyProviderHttp} from '../../provider-connection/provider-failure.js';
import { assertNoSecrets } from "../secret-guard.js";
import { estimateProviderUsageCost } from "../../usage/provider-cost.js";
import type { ProviderUsageRecordV1,UsageExecutionContext } from "../../usage/provider-usage.service.js";
import { UsageCategorySchema } from "../../usage/provider-usage.service.js";
import {assertTaskCostWithinLimit,conservativeRequestTokens} from "../../usage/task-cost-guard.js";
import {requestContextMetadata} from '../../usage/request-context-metadata.js';
import {runProviderOperation} from '../operation-scope.js';

import { loadModelProviderConfig } from "../model-provider.config.js";
import {
  OPENAI_SALES_RUNTIME_MODEL,
  productModelDefaultForSchema,
  OPENAI_STANDARD_RUNTIME_MODEL,
  openAICostCandidateDefault,
  isRequestedOpenAIModel,
  openAIReasoningEffortFor,
  resolveOpenAIModelForEnvironment,
  type OpenAIReasoningEffort,
} from "../../provider-connection/openai-model-routing.js";
import type {
  ModelProviderAdapter,
  StructuredModelProviderRequest,
} from "./model-provider.adapter.js";

const DEFAULT_ENDPOINT = "https://api.openai.com/v1/responses";
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_SUPPORTED_OUTPUT_TOKENS = 32_768;

const JsonSchemaDefinitionSchema = z.record(z.string(), z.unknown()).refine(
  (schema) => schema.type === "object",
  { message: "Structured Output JSON Schema must describe an object." },
);

const OpenAIResponseEnvelopeSchema = z
  .object({
    id: z.string().optional(),
    model: z.string().optional(),
    service_tier: z.string().optional(),
    status: z.string().optional(),
    usage: z
      .object({
        input_tokens: z.number().int().nonnegative(),
        input_tokens_details: z
          .object({ cached_tokens: z.number().int().nonnegative().optional(), cache_write_tokens: z.number().int().nonnegative().optional() })
          .passthrough()
          .optional(),
        output_tokens: z.number().int().nonnegative(),
        total_tokens: z.number().int().nonnegative(),
      })
      .passthrough()
      .optional(),
    output_text: z.string().optional(),
    output: z
      .array(
        z
          .object({
            content: z
              .array(
                z
                  .object({
                    type: z.string().optional(),
                    text: z.string().optional(),
                  })
                  .passthrough(),
              )
              .optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

export const OpenAIProviderErrorCodeSchema = z.enum([
  "CONFIGURATION_ERROR",
  "AUTHENTICATION_ERROR",
  "INVALID_API_KEY", "INSUFFICIENT_QUOTA", "BILLING_REQUIRED", "NETWORK_ERROR", "UNKNOWN_PROVIDER_ERROR", "SYSTEM_ERROR",
  "RATE_LIMITED",
  "TIMEOUT",
  "INVALID_REQUEST",
  "MODEL_UNAVAILABLE",
  "TASK_LIMIT_EXCEEDED",
  "PROVIDER_ERROR",
  "INVALID_RESPONSE",
  "MALFORMED_STRUCTURED_OUTPUT",
]);

export type OpenAIProviderErrorCode = z.infer<typeof OpenAIProviderErrorCodeSchema>;

const NETWORK_CODES = {
  ENOTFOUND: "DNS_ERROR", EAI_AGAIN: "DNS_ERROR",
  CERT_HAS_EXPIRED: "TLS_ERROR", DEPTH_ZERO_SELF_SIGNED_CERT: "TLS_ERROR",
  SELF_SIGNED_CERT_IN_CHAIN: "TLS_ERROR", UNABLE_TO_VERIFY_LEAF_SIGNATURE: "TLS_ERROR",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "TLS_ERROR", ERR_TLS_CERT_ALTNAME_INVALID: "TLS_ERROR",
  ECONNREFUSED: "CONNECTION_ERROR", ECONNRESET: "CONNECTION_ERROR",
  EPIPE: "CONNECTION_ERROR", ENETUNREACH: "CONNECTION_ERROR", EHOSTUNREACH: "CONNECTION_ERROR",
  UND_ERR_SOCKET: "CONNECTION_ERROR", ETIMEDOUT: "TIMEOUT",
  UND_ERR_CONNECT_TIMEOUT: "TIMEOUT", UND_ERR_HEADERS_TIMEOUT: "TIMEOUT", UND_ERR_BODY_TIMEOUT: "TIMEOUT",
} as const;

export interface ProviderTransportDiagnostics {
  failureStage: string;
  provider: string;
  model: string;
  httpRequestAttempted: boolean;
  httpStatus: number | null;
  networkErrorCode: string | null;
  causeCode: string | null;
  errorName: string | null;
  errorType: string | null;
  causeName: string | null;
  causeType: string | null;
  timeout: boolean;
  retryCount: number;
  requestDurationMs: number;
  providerErrorCategory: string;
  sanitizedErrorMessage: string;
  providerErrorType: string | null;
  providerErrorCode: string | null;
  providerErrorParam: string | null;
  providerRequestId: string | null;
  sanitizedProviderMessage: string | null;
}

function safeErrorIdentity(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value !== "string") return null;
  const candidate=value.trim();
  return /^[A-Za-z0-9_$][A-Za-z0-9_$.:_-]{0,79}$/.test(candidate) ? candidate : null;
}

function safeConstructorName(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  return safeErrorIdentity((value as {constructor?:{name?:unknown}}).constructor?.name);
}

function safeProviderParam(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim();
  return /^[A-Za-z0-9_$][A-Za-z0-9_$.:\[\]_-]{0,159}$/.test(candidate) ? candidate : null;
}

function sanitizeProviderMessage(value: unknown, apiKey: string): string | null {
  if (typeof value !== "string") return null;
  let candidate = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/https?:\/\/\S+/gi, "[REDACTED_URL]")
    .replace(/\b[A-Za-z]:\\[^\s]+/g, "[REDACTED_PATH]")
    .replace(/\b(?:Bearer\s+|sk-|EAA)[A-Za-z0-9._-]+/gi, "[REDACTED_CREDENTIAL]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 800);
  if (!candidate) return null;
  try {
    assertNoSecrets(candidate, "sanitized OpenAI provider error", [apiKey]);
  } catch {
    candidate = "OpenAI rejected the request; provider detail was redacted.";
  }
  return candidate;
}

const SAFE_ERROR_MESSAGES: Readonly<Record<OpenAIProviderErrorCode, string>> = {
  CONFIGURATION_ERROR: "OpenAI Provider configuration is incomplete or invalid.",
  AUTHENTICATION_ERROR: "OpenAI Provider authentication failed.",
  INVALID_API_KEY: "The configured API key was rejected. Check the key and project; do not retry unchanged credentials.",
  INSUFFICIENT_QUOTA: "Provider quota is unavailable. Check the matching API project billing; no automatic retry was attempted.",
  BILLING_REQUIRED: "Provider billing or spending limit requires account review. This is not a live balance reading.",
  NETWORK_ERROR: "The provider could not be reached. Check connectivity before a manual retry; prior request outcome may be unknown.",
  UNKNOWN_PROVIDER_ERROR: "Provider rejected the request without a recognized cause. Inspect the safe diagnostic code before retrying.",
  SYSTEM_ERROR: "Local request preparation failed. No provider request was attempted. Keep diagnostics for support.",
  RATE_LIMITED: "OpenAI Provider rate limit was reached.",
  TIMEOUT: "OpenAI Provider request timed out.",
  INVALID_REQUEST: "OpenAI Provider rejected the request.",
  MODEL_UNAVAILABLE: "The selected model is unavailable or not authorized. Choose an available model; no fallback was attempted.",
  TASK_LIMIT_EXCEEDED: "The task exceeds the configured token or cost limit. No API request was sent.",
  PROVIDER_ERROR: "OpenAI Provider returned a service error.",
  INVALID_RESPONSE: "OpenAI Provider returned an incomplete response.",
  MALFORMED_STRUCTURED_OUTPUT: "OpenAI Provider returned malformed structured output.",
};

export class OpenAIProviderError extends Error {
  readonly retryable: boolean;
  transportDiagnostics?: ProviderTransportDiagnostics;

  constructor(readonly code: OpenAIProviderErrorCode) {
    super(SAFE_ERROR_MESSAGES[code]);
    this.name = "OpenAIProviderError";
    this.retryable = ["RATE_LIMITED", "TIMEOUT", "PROVIDER_ERROR"].includes(code);
  }
}

export interface OpenAIResponsesProviderConfig {
  apiKey: string;
  modelKey: string;
  structuredOutputName: string;
  structuredOutputSchema: Record<string, unknown>;
  strictStructuredOutput?: boolean;
  endpoint?: string;
  timeoutMs?: number;
  maxOutputTokens?: number;
  maxTaskCostUsd?: number;
  maxInputTokens?:number;
  reasoningEffort?: OpenAIReasoningEffort;
  usageExecutionContext?: UsageExecutionContext;
  usageSink?: (record:ProviderUsageRecordV1)=>Promise<void>;
  projectId?:string;
  /** Runs after local validation/body assembly and before transport is marked attempted. */
  beforeHttpRequest?: () => Promise<void>;
}

export interface OpenAIResponseMetrics {
  responseId: string | null;
  model: string;
  serviceTier: string | null;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens?: number | null;
  outputTokens: number;
  totalTokens: number;
}

export type ProviderFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

function requiredCredential(environment: Readonly<Record<string, string | undefined>>): string {
  const credential = environment.AI_PROVIDER_API_KEY?.trim() || environment.OPENAI_API_KEY?.trim();
  if (!credential) throw new OpenAIProviderError("CONFIGURATION_ERROR");
  return credential;
}

function optionalTimeoutMs(environment: Readonly<Record<string, string | undefined>>): number | undefined {
  const raw = environment.AI_PROVIDER_TIMEOUT_MS?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) throw new OpenAIProviderError("CONFIGURATION_ERROR");
  const timeoutMs = Number(raw);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 300_000) {
    throw new OpenAIProviderError("CONFIGURATION_ERROR");
  }
  return timeoutMs;
}

export function loadOpenAIResponsesProviderConfig(
  structuredOutputName: string,
  structuredOutputSchema: Record<string, unknown>,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): OpenAIResponsesProviderConfig {
  let base: ReturnType<typeof loadModelProviderConfig>;
  try {
    const defaultModel = productModelDefaultForSchema(structuredOutputName);
    base = loadModelProviderConfig({
      ...environment,
      AI_MODEL_PROVIDER: environment.AI_MODEL_PROVIDER?.trim() || "openai",
      AI_MODEL_NAME: resolveOpenAIModelForEnvironment(environment,
        openAICostCandidateDefault(structuredOutputName, environment, defaultModel)),
    });
  } catch {
    throw new OpenAIProviderError("CONFIGURATION_ERROR");
  }
  if (base.providerKey.toLowerCase() !== "openai") {
    throw new OpenAIProviderError("CONFIGURATION_ERROR");
  }
  const timeoutMs = optionalTimeoutMs(environment);
  return {
    apiKey: requiredCredential(environment),
    ...(environment.OPENAI_PROJECT_ID?.trim()?{projectId:environment.OPENAI_PROJECT_ID.trim()}:{}),
    modelKey: base.modelKey,
    reasoningEffort: openAIReasoningEffortFor(structuredOutputName),
    structuredOutputName,
    structuredOutputSchema,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

function classifyHttpFailure(status: number,code:string|null=null,type:string|null=null): OpenAIProviderError {
  return new OpenAIProviderError(classifyProviderHttp(status,code,type));
}

function responseText(envelope: z.infer<typeof OpenAIResponseEnvelopeSchema>): string | null {
  if (envelope.output_text?.trim()) return envelope.output_text;
  for (const item of envelope.output ?? []) {
    for (const content of item.content ?? []) {
      if (content.type === "output_text" && content.text?.trim()) return content.text;
    }
  }
  return null;
}

export class OpenAIResponsesProviderAdapter implements ModelProviderAdapter {
  readonly providerKey = "openai";
  readonly modelKey: string;
  readonly reasoningEffort: OpenAIReasoningEffort;
  readonly #apiKey: string;
  readonly #structuredOutputName: string;
  readonly #structuredOutputSchema: Record<string, unknown>;
  readonly #strictStructuredOutput: boolean;
  readonly #endpoint: string;
  readonly #timeoutMs: number;
  readonly #maxOutputTokens: number | undefined;
  readonly #maxTaskCostUsd: number | undefined;
  readonly #maxInputTokens:number|undefined;
  readonly #fetch: ProviderFetch;
  readonly #projectId:string|undefined;
  readonly #beforeHttpRequest:OpenAIResponsesProviderConfig["beforeHttpRequest"];
  #transport = { failureStage: "REQUEST_PREPARATION", httpRequestAttempted: false,
    httpStatus: null as number | null, networkErrorCode: null as string | null, causeCode: null as string | null,
    errorName:null as string|null,errorType:null as string|null,causeName:null as string|null,causeType:null as string|null,
    providerErrorType:null as string|null,providerErrorCode:null as string|null,
    providerErrorParam:null as string|null,providerRequestId:null as string|null,
    sanitizedProviderMessage:null as string|null };
  lastResponseMetrics: OpenAIResponseMetrics | null = null;
  lastUsageRecord: ProviderUsageRecordV1 | null = null;
  #requestInputUpperBound:number|null=null;
  readonly #usageSink: OpenAIResponsesProviderConfig["usageSink"];
  readonly #usageContext: OpenAIResponsesProviderConfig["usageExecutionContext"];

  constructor(config: OpenAIResponsesProviderConfig, fetchImplementation: ProviderFetch = fetch) {
    this.#apiKey = config.apiKey.trim();
    this.modelKey = config.modelKey.trim();
    this.reasoningEffort = config.reasoningEffort ?? openAIReasoningEffortFor(config.structuredOutputName);
    this.#structuredOutputName = config.structuredOutputName.trim();
    this.#structuredOutputSchema = JsonSchemaDefinitionSchema.parse(config.structuredOutputSchema);
    this.#strictStructuredOutput = config.strictStructuredOutput ?? true;
    this.#endpoint = config.endpoint ?? DEFAULT_ENDPOINT;
    this.#timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#maxOutputTokens = config.maxOutputTokens;
    this.#maxTaskCostUsd = config.maxTaskCostUsd;
    this.#maxInputTokens=config.maxInputTokens;
    this.#fetch = fetchImplementation;
    this.#projectId=config.projectId;
    this.#beforeHttpRequest=config.beforeHttpRequest;
    if(this.#projectId!==undefined&&!/^proj_[A-Za-z0-9_-]{1,100}$/.test(this.#projectId))throw new OpenAIProviderError('CONFIGURATION_ERROR');
    this.#usageSink=config.usageSink;this.#usageContext=config.usageExecutionContext;
    if(this.#usageSink&&!this.#usageContext)throw new OpenAIProviderError("CONFIGURATION_ERROR");
    if(this.#usageContext){
      z.object({category:UsageCategorySchema,purpose:z.string().min(1)}).strict().parse(this.#usageContext);
      assertNoSecrets(this.#usageContext,"usage execution configuration",[this.#apiKey]);
    }

    if (!this.#apiKey || !this.modelKey || !/^[A-Za-z0-9_-]{1,64}$/.test(this.#structuredOutputName)) {
      throw new OpenAIProviderError("CONFIGURATION_ERROR");
    }
    if (!Number.isInteger(this.#timeoutMs) || this.#timeoutMs < 1_000 || this.#timeoutMs > 300_000) {
      throw new OpenAIProviderError("CONFIGURATION_ERROR");
    }
    if (this.#maxOutputTokens !== undefined
      && (!Number.isInteger(this.#maxOutputTokens)
        || this.#maxOutputTokens < 1
        || this.#maxOutputTokens > MAX_SUPPORTED_OUTPUT_TOKENS)) {
      throw new OpenAIProviderError("CONFIGURATION_ERROR");
    }
    let endpoint: URL;
    try {
      endpoint = new URL(this.#endpoint);
    } catch {
      throw new OpenAIProviderError("CONFIGURATION_ERROR");
    }
    if (endpoint.protocol !== "https:") throw new OpenAIProviderError("CONFIGURATION_ERROR");
  }

  safeFailureEvidence() {
    return {
      httpAttempted: this.#transport.httpRequestAttempted,
      providerHttpStatus: this.#transport.httpStatus,
      providerModel: this.modelKey,
    } as const;
  }

  async generateStructured(request: StructuredModelProviderRequest): Promise<unknown> {
    return runProviderOperation(()=>this.#generateMeasured(request));
  }
  async #generateMeasured(request: StructuredModelProviderRequest): Promise<unknown> {
    assertCloudLicenseReady();
    const attempt=randomUUID(),timestamp=new Date().toISOString();let outcome:"success"|"failure"="failure",failureCode:string|null=null;let primaryFailure:unknown;let primaryFailed=false;
    const started = performance.now();
    this.#transport = { failureStage: "REQUEST_PREPARATION", httpRequestAttempted: false,
      httpStatus: null, networkErrorCode: null, causeCode: null,
      errorName:null,errorType:null,causeName:null,causeType:null,
      providerErrorType:null,providerErrorCode:null,providerErrorParam:null,
      providerRequestId:null,sanitizedProviderMessage:null };
    this.lastUsageRecord=null;this.lastResponseMetrics=null;this.#requestInputUpperBound=null;
    try{const result=await this.#generate(request);outcome="success";return result;}
    catch (error) {
      primaryFailure=error;primaryFailed=true;
      failureCode=error instanceof OpenAIProviderError?error.code:'SYSTEM_ERROR';
      if (error instanceof OpenAIProviderError) {
        const status = this.#transport.httpStatus;
        const networkCode = this.#transport.causeCode ?? this.#transport.networkErrorCode;
        const knownNetworkCategory=networkCode&&Object.hasOwn(NETWORK_CODES,networkCode)
          ? NETWORK_CODES[networkCode as keyof typeof NETWORK_CODES] : null;
        const category = status === 401 || status === 403 ? "AUTHENTICATION_ERROR"
          : status === 429 ? error.code : status === 408 || error.code === "TIMEOUT" ? "TIMEOUT"
          : status !== null && status >= 500 ? "PROVIDER_5XX"
          : status !== null && status >= 400 ? "PROVIDER_4XX"
          : knownNetworkCategory ?? "UNKNOWN_TRANSPORT_ERROR";
        const diagnostics: ProviderTransportDiagnostics = { ...this.#transport, provider: "openai",
          model: /^[A-Za-z0-9._-]{1,120}$/.test(this.modelKey) ? this.modelKey : "REDACTED",
          timeout: category === "TIMEOUT", retryCount: 0,
          requestDurationMs: Math.max(0, Math.round(performance.now() - started)),
          providerErrorCategory: category, sanitizedErrorMessage: SAFE_ERROR_MESSAGES[error.code] };
        // Never copy the original message, stack, headers, body, or arbitrary cause properties.
        try { assertNoSecrets(diagnostics, "provider transport diagnostics", [this.#apiKey]); }
        catch {
          diagnostics.networkErrorCode = diagnostics.causeCode = diagnostics.errorName = diagnostics.errorType = null;
          diagnostics.causeName = diagnostics.causeType = null;
          diagnostics.providerErrorType = diagnostics.providerErrorCode = diagnostics.providerErrorParam = null;
          diagnostics.providerRequestId = diagnostics.sanitizedProviderMessage = null;
          try { assertNoSecrets(diagnostics, "redacted provider transport diagnostics", [this.#apiKey]); }
          catch { diagnostics.model = "REDACTED"; assertNoSecrets(diagnostics, "fully redacted provider transport diagnostics", [this.#apiKey]); }
        }
        error.transportDiagnostics = diagnostics;
      }
      throw error;
    }
    finally{
      if(this.#usageSink&&this.#usageContext){const m=this.lastResponseMetrics as OpenAIResponseMetrics|null;
        const legacyContext=request.context&&typeof request.context==="object"
          ? request.context as {agentId?:unknown;campaign?:{id?:unknown}} : {};
        const identity=request.usageIdentity??{
          agentId:typeof legacyContext.agentId==="string"?legacyContext.agentId:request.agentPackage.manifest.agentId,
          taskId:request.task.id,
          campaignId:typeof legacyContext.campaign?.id==="string"?legacyContext.campaign.id:null,
        };
        const record:ProviderUsageRecordV1={schemaVersion:"1.0.0",callKey:m?.responseId?`openai:${m.responseId}`:`attempt:${attempt}`,timestamp,
          agentKey:identity.agentId,provider:this.providerKey,model:m?.model??this.modelKey,
          reasoningEffort:this.reasoningEffort,
          inputTokens:m?.inputTokens??null,cachedInputTokens:m?.cachedInputTokens??null,cacheWriteTokens:m?.cacheWriteTokens??null,outputTokens:m?.outputTokens??null,totalTokens:m?.totalTokens??null,
          estimatedCostUsd:m?estimateProviderUsageCost(m):null,actualCostUsd:null,billingCurrency:"USD",usageCategory:this.#usageContext.category,purpose:this.#usageContext.purpose,
          taskId:identity.taskId,campaignId:identity.campaignId,
          requestInputUpperBoundTokens:this.#requestInputUpperBound,
          requestContextBytes:requestContextMetadata(request),
          requestDiagnostics:{requestedModel:this.modelKey,projectRef:this.#projectId?createHash('sha256').update(this.#projectId).digest('hex').slice(0,24):null,
            httpAttempted:this.#transport.httpRequestAttempted,httpStatus:this.#transport.httpStatus,providerCode:this.#transport.providerErrorCode,providerType:this.#transport.providerErrorType,
            failureCode,retryCount:0},
          ...(identity.advisoryRunId!==undefined?{advisoryRunId:identity.advisoryRunId}:{}),
          ...(identity.contributionId!==undefined?{contributionId:identity.contributionId}:{}),
          ...(identity.advisoryPurpose!==undefined?{advisoryPurpose:identity.advisoryPurpose}:{}),
          ...(identity.conversationId!==undefined?{conversationId:identity.conversationId}:{}),
          outcome,providerResponseId:m?.responseId??null,origin:"runtime",source:"provider-adapter"};
        try{
          assertNoSecrets(record,"provider usage",[this.#apiKey]);this.lastUsageRecord=record;await this.#usageSink(record);
        }catch(usageError){
          // Never replace the first provider failure with a secondary ledger
          // error. A successful response still fails closed if accounting fails.
          if(primaryFailed)throw primaryFailure;
          throw usageError;
        }
      }
    }
  }

  async #generate(request: StructuredModelProviderRequest): Promise<unknown> {
    assertCloudLicenseReady();
    this.lastResponseMetrics = null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.#timeoutMs);
    timeout.unref();

    let response: Response;
    try {
      this.#requestInputUpperBound=conservativeRequestTokens(JSON.stringify({instructions:request.instructions.content,task:request.task,context:request.context,schema:this.#structuredOutputSchema}));
      if(this.#maxInputTokens!==undefined&&(!Number.isSafeInteger(this.#maxInputTokens)||this.#maxInputTokens<=0||this.#requestInputUpperBound>this.#maxInputTokens))throw new Error('TASK_INPUT_TOKEN_LIMIT_EXCEEDED');
      if(this.#maxTaskCostUsd!==undefined){
        assertTaskCostWithinLimit({model:this.modelKey,inputTokens:this.#requestInputUpperBound,
          maxOutputTokens:this.#maxOutputTokens??32768,maxCostUsd:this.#maxTaskCostUsd});
      }
      const body = JSON.stringify({
        model: this.modelKey, reasoning: { effort: this.reasoningEffort }, instructions: request.instructions.content,
        input: JSON.stringify({ task: request.task, context: request.context }),
        ...(this.#maxOutputTokens === undefined ? {} : { max_output_tokens: this.#maxOutputTokens }),
        text: { format: { type: "json_schema", name: this.#structuredOutputName,
          strict: this.#strictStructuredOutput, schema: this.#structuredOutputSchema } },
        store: false,
      });
      await this.#beforeHttpRequest?.();
      this.#transport.failureStage = "HTTP_REQUEST";
      this.#transport.httpRequestAttempted = true;
      response = await this.#fetch(this.#endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.#apiKey}`,
          "content-type": "application/json",
          ...(this.#projectId?{'OpenAI-Project':this.#projectId}:{}),
        },
        body,
        signal: controller.signal,
      });
    } catch (error) {
      if(error instanceof Error&&/^TASK_(?:INPUT_TOKEN_LIMIT|COST_LIMIT)_EXCEEDED$/.test(error.message))throw new OpenAIProviderError('TASK_LIMIT_EXCEEDED');
      if (error && typeof error === "object") {
        const failure = error as { name?: unknown; code?: unknown; cause?: unknown };
        const cause=failure.cause&&typeof failure.cause==="object"
          ? failure.cause as {name?:unknown;code?:unknown} : null;
        this.#transport.errorName = safeErrorIdentity(failure.name);
        this.#transport.errorType = safeConstructorName(error);
        this.#transport.networkErrorCode = safeErrorIdentity(failure.code);
        this.#transport.causeName = safeErrorIdentity(cause?.name);
        this.#transport.causeType = safeConstructorName(cause);
        this.#transport.causeCode = safeErrorIdentity(cause?.code);
      }
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new OpenAIProviderError("TIMEOUT");
      }
      throw new OpenAIProviderError(this.#transport.httpRequestAttempted?"NETWORK_ERROR":"SYSTEM_ERROR");
    } finally {
      clearTimeout(timeout);
    }

    this.#transport.httpStatus = response.status;
    this.#transport.failureStage = response.ok ? "RESPONSE_BODY" : "HTTP_RESPONSE";
    this.#transport.providerRequestId = safeErrorIdentity(response.headers.get("x-request-id"));

    let decoded: unknown;
    try {
      decoded = await response.json();
    } catch {
      if(!response.ok)throw classifyHttpFailure(response.status);
      throw new OpenAIProviderError("INVALID_RESPONSE");
    }
    // Capture billable usage independently of response/content validity or business outcome.
    const d=decoded&&typeof decoded==="object"?decoded as Record<string,unknown>:{};
    if (!response.ok) {
      const providerError = d.error && typeof d.error === "object"
        ? d.error as Record<string, unknown>
        : null;
      this.#transport.providerErrorType = safeErrorIdentity(providerError?.type);
      this.#transport.providerErrorCode = safeErrorIdentity(providerError?.code);
      this.#transport.providerErrorParam = safeProviderParam(providerError?.param);
      // Provider prose can echo customer input. Keep structured identities only.
      this.#transport.sanitizedProviderMessage = null;
    }
    const metrics=OpenAIResponseEnvelopeSchema.shape.usage.safeParse(d.usage);
    if(metrics.success&&metrics.data){const u=metrics.data;
      if(u.total_tokens===u.input_tokens+u.output_tokens
        &&(u.input_tokens_details?.cached_tokens??0)+(u.input_tokens_details?.cache_write_tokens??0)<=u.input_tokens){
        this.lastResponseMetrics={responseId:typeof d.id==="string"?d.id:null,model:typeof d.model==="string"?d.model:this.modelKey,serviceTier:typeof d.service_tier==="string"?d.service_tier:null,inputTokens:u.input_tokens,cachedInputTokens:u.input_tokens_details?.cached_tokens??0,cacheWriteTokens:u.input_tokens_details?.cache_write_tokens??null,outputTokens:u.output_tokens,totalTokens:u.total_tokens};
        try{assertNoSecrets(this.lastResponseMetrics,"provider usage metadata",[this.#apiKey]);}
        catch{this.lastResponseMetrics={...this.lastResponseMetrics,responseId:null,model:this.modelKey,serviceTier:null};}
      }
    }
    if (!response.ok) {
      throw classifyHttpFailure(response.status,this.#transport.providerErrorCode,this.#transport.providerErrorType);
    }
    this.#transport.failureStage = "STRUCTURED_OUTPUT";
    const parsed = OpenAIResponseEnvelopeSchema.safeParse(decoded);
    if (!parsed.success || (parsed.data.status && parsed.data.status !== "completed")) {
      throw new OpenAIProviderError("INVALID_RESPONSE");
    }
    if (!parsed.data.model || !isRequestedOpenAIModel(parsed.data.model, this.modelKey)) {
      throw new OpenAIProviderError("INVALID_RESPONSE");
    }
    if (!parsed.data.usage||!this.lastResponseMetrics) throw new OpenAIProviderError("INVALID_RESPONSE");
    const text = responseText(parsed.data);
    if (!text) throw new OpenAIProviderError("INVALID_RESPONSE");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new OpenAIProviderError("MALFORMED_STRUCTURED_OUTPUT");
    }
  }
}
