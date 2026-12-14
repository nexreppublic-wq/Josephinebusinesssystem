import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertCloudLicenseReady } from "../../student-license.mjs";

import type { ApplicationDatabase } from "../../database/database.js";
import { assertNoSecrets } from "../agent-runtime/secret-guard.js";
import { estimateProviderUsageCost } from "../usage/provider-cost.js";
import {classifyProviderHttp} from './provider-failure.js';
import { ProviderUsageService } from "../usage/provider-usage.service.js";
import type {RuntimeOperationScope} from '../agent-runtime/operation-scope.js';
import {
  OPENAI_CONNECTION_TEST_MODEL,
  OPENAI_SALES_RUNTIME_MODEL,
  OPENAI_STANDARD_RUNTIME_MODEL,
  isRequestedOpenAIModel,
  openAIReasoningEffortFor,
  resolveOpenAIModelForEnvironment,
} from "./openai-model-routing.js";

export {
  OPENAI_CONNECTION_TEST_MODEL,
  OPENAI_SALES_RUNTIME_MODEL,
  OPENAI_STANDARD_RUNTIME_MODEL,
} from "./openai-model-routing.js";

export const OpenAIConnectionStates = [
  "NOT_CONNECTED", "CONNECTED", "INVALID_API_KEY", "INSUFFICIENT_QUOTA",
  "BILLING_REQUIRED", "RATE_LIMITED", "NETWORK_ERROR", "PROVIDER_ERROR", "UNKNOWN",
] as const;
export type OpenAIConnectionState = typeof OpenAIConnectionStates[number];
export type OpenAIConnectionFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const ENDPOINT = "https://api.openai.com/v1/responses";
const AAD_PREFIX = "openai-provider-connection-v1";
const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

type MutableEnvironment = Record<string, string | undefined>;
type ConnectionRow = {
  status: OpenAIConnectionState;
  credential_source: "LOCAL_ENCRYPTED_VAULT" | "SERVER_ENVIRONMENT";
  credential_id: string;
  ciphertext: string | null;
  nonce: string | null;
  auth_tag: string | null;
  key_fingerprint_sha256: string;
  masked_hint: string;
  model_policy: string;
  last_tested_at: Date | string | null;
  provider_response_id: string | null;
  provider_error_code: string | null;
};

export interface OpenAIProviderConnectionStatus {
  provider: "openai";
  status: OpenAIConnectionState;
  credentialConfigured: boolean;
  credentialSource: "LOCAL_ENCRYPTED_VAULT" | "SERVER_ENVIRONMENT" | null;
  maskedCredential: string | null;
  modelPolicy: "SYSTEM_ROUTING";
  defaultModel: string;
  salesModel: string;
  connectionTestModel: string;
  reasoningPolicy: "ADAPTIVE_BY_WORKLOAD";
  connectionTestReasoningEffort: "low" | "medium" | "high";
  lastTestedAt: string | null;
  providerResponseId: string | null;
  errorCode: string | null;
  browserCredentialExposure: false;
  restartRequired: false;
}

export interface OpenAIProviderConnectionOptions {
  operationScope?: RuntimeOperationScope;
  environment?: MutableEnvironment;
  fetchImplementation?: OpenAIConnectionFetch;
  endpoint?: string;
  timeoutMs?: number;
  vaultKeyPath?: string;
  keyProvider?: () => Promise<Buffer>;
  now?: () => Date;
}

function credentialFromEnvironment(environment: MutableEnvironment): string | null {
  return environment.AI_PROVIDER_API_KEY?.trim() || environment.OPENAI_API_KEY?.trim() || null;
}

function validateCredential(value: unknown): string {
  if (typeof value !== "string") throw new Error("INVALID_API_KEY_FORMAT");
  const credential = value.trim();
  if (credential.length < 20 || credential.length > 512 || /\s/.test(credential)) {
    throw new Error("INVALID_API_KEY_FORMAT");
  }
  return credential;
}

function fingerprint(credential: string): string {
  return createHash("sha256").update(credential).digest("hex");
}

function masked(credential: string): string {
  return `${credential.startsWith("sk-") ? "sk-" : "key-"}...${credential.slice(-4)}`;
}

function safeIdentity(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim();
  return /^[A-Za-z0-9_$][A-Za-z0-9_$.:_-]{0,159}$/.test(candidate) ? candidate : null;
}

function classifyResponse(status: number, body: unknown): { state: OpenAIConnectionState; code: string | null } {
  const error = body && typeof body === "object" && "error" in body && body.error && typeof body.error === "object"
    ? body.error as Record<string, unknown> : {};
  const code = safeIdentity(error.code) ?? safeIdentity(error.type);
  const category=classifyProviderHttp(status,safeIdentity(error.code),safeIdentity(error.type));
  return {state:OpenAIConnectionStates.includes(category as OpenAIConnectionState)?category as OpenAIConnectionState:'UNKNOWN',code};
}

async function readResponseBody(response: Response): Promise<unknown> {
  try { return await response.json(); } catch { return {}; }
}

export class OpenAIProviderConnectionService {
  readonly #environment: MutableEnvironment;
  readonly #fetch: OpenAIConnectionFetch;
  readonly #endpoint: string;
  readonly #timeoutMs: number;
  readonly #vaultKeyPath: string;
  readonly #keyProvider: (() => Promise<Buffer>) | undefined;
  readonly #now: () => Date;
  readonly #scope:RuntimeOperationScope|undefined;

  constructor(readonly database: ApplicationDatabase, options: OpenAIProviderConnectionOptions = {}) {
    this.#environment = options.environment ?? process.env;
    this.#fetch = options.fetchImplementation ?? fetch;
    this.#endpoint = options.endpoint ?? ENDPOINT;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    this.#vaultKeyPath = resolve(options.vaultKeyPath
      ?? this.#environment.OPENAI_CREDENTIAL_VAULT_KEY_PATH?.trim()
      ?? resolve(projectRoot, "storage/private-config/openai-provider-vault.key"));
    this.#keyProvider = options.keyProvider;
    this.#now = options.now ?? (() => new Date());
    this.#scope=options.operationScope;
    if (new URL(this.#endpoint).protocol !== "https:" || this.#timeoutMs < 1_000 || this.#timeoutMs > 60_000) {
      throw new Error("OPENAI_CONNECTION_CONFIGURATION_INVALID");
    }
  }

  async #row(): Promise<ConnectionRow | null> {
    const result = await this.database.query<ConnectionRow>("SELECT * FROM openai_provider_connections WHERE singleton=true");
    return result.rows[0] ?? null;
  }

  async #vaultKey(): Promise<Buffer> {
    if (this.#keyProvider) {
      const key = await this.#keyProvider();
      if (key.length !== 32) throw new Error("OPENAI_VAULT_KEY_INVALID");
      return key;
    }
    const configured = this.#environment.OPENAI_CREDENTIAL_ENCRYPTION_KEY?.trim();
    if (configured) {
      const key = Buffer.from(configured, "base64");
      if (key.length !== 32) throw new Error("OPENAI_VAULT_KEY_INVALID");
      return key;
    }
    await mkdir(dirname(this.#vaultKeyPath), { recursive: true, mode: 0o700 });
    try {
      const handle = await open(this.#vaultKeyPath, "wx", 0o600);
      try { await handle.writeFile(`${randomBytes(32).toString("base64")}\n`, "utf8"); }
      finally { await handle.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const stat = await lstat(this.#vaultKeyPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("OPENAI_VAULT_KEY_INVALID");
    await chmod(this.#vaultKeyPath, 0o600);
    const key = Buffer.from((await readFile(this.#vaultKeyPath, "utf8")).trim(), "base64");
    if (key.length !== 32) throw new Error("OPENAI_VAULT_KEY_INVALID");
    return key;
  }

  async status(): Promise<OpenAIProviderConnectionStatus> {
    return this.#scope?this.#scope.run(()=>this.#status()):this.#status();
  }
  async #status(): Promise<OpenAIProviderConnectionStatus> {
    const row = await this.#row();
    const environmentCredential = credentialFromEnvironment(this.#environment);
    const environmentMissing = row?.credential_source === "SERVER_ENVIRONMENT" && !environmentCredential;
    const configured = Boolean(row && !environmentMissing) || Boolean(!row && environmentCredential);
    const effectiveModel = resolveOpenAIModelForEnvironment(this.#environment, OPENAI_STANDARD_RUNTIME_MODEL);
    return {
      provider: "openai",
      status: environmentMissing ? "NOT_CONNECTED" : row?.status ?? "NOT_CONNECTED",
      credentialConfigured: configured,
      credentialSource: row?.credential_source ?? (environmentCredential ? "SERVER_ENVIRONMENT" : null),
      maskedCredential: environmentMissing ? null : row?.masked_hint ?? (environmentCredential ? masked(environmentCredential) : null),
      modelPolicy: "SYSTEM_ROUTING",
      defaultModel: effectiveModel,
      salesModel: effectiveModel,
      connectionTestModel: effectiveModel,
      reasoningPolicy: "ADAPTIVE_BY_WORKLOAD",
      connectionTestReasoningEffort: openAIReasoningEffortFor("connection_test"),
      lastTestedAt: row?.last_tested_at ? new Date(row.last_tested_at).toISOString() : null,
      providerResponseId: row?.provider_response_id ?? null,
      errorCode: row?.provider_error_code ?? null,
      browserCredentialExposure: false,
      restartRequired: false,
    };
  }

  async saveCredential(raw: unknown): Promise<OpenAIProviderConnectionStatus> {
    return this.#scope?this.#scope.run(()=>this.#saveCredential(raw)):this.#saveCredential(raw);
  }
  async #saveCredential(raw: unknown): Promise<OpenAIProviderConnectionStatus> {
    const credential = validateCredential(raw);
    const id = randomUUID();
    const key = await this.#vaultKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(`${AAD_PREFIX}:${id}`));
    const ciphertext = Buffer.concat([cipher.update(credential, "utf8"), cipher.final()]);
    await this.database.query(`INSERT INTO openai_provider_connections(
      singleton,status,credential_source,credential_id,ciphertext,nonce,auth_tag,
      key_fingerprint_sha256,masked_hint,model_policy,last_tested_at,provider_response_id,provider_error_code,updated_at
    ) VALUES(true,'NOT_CONNECTED','LOCAL_ENCRYPTED_VAULT',$1,$2,$3,$4,$5,$6,'SYSTEM_ROUTING',NULL,NULL,NULL,$7)
    ON CONFLICT(singleton) DO UPDATE SET status='NOT_CONNECTED',credential_source='LOCAL_ENCRYPTED_VAULT',
      credential_id=$1,ciphertext=$2,nonce=$3,auth_tag=$4,key_fingerprint_sha256=$5,masked_hint=$6,
      model_policy='SYSTEM_ROUTING',last_tested_at=NULL,provider_response_id=NULL,provider_error_code=NULL,updated_at=$7`, [
      id, ciphertext.toString("base64"), nonce.toString("base64"), cipher.getAuthTag().toString("base64"),
      fingerprint(credential), masked(credential), this.#now().toISOString(),
    ]);
    delete this.#environment.AI_PROVIDER_API_KEY;
    delete this.#environment.OPENAI_API_KEY;
    return this.status();
  }

  async #credential(row: ConnectionRow | null): Promise<string> {
    if (!row || row.credential_source === "SERVER_ENVIRONMENT") {
      const credential = credentialFromEnvironment(this.#environment);
      if (!credential) throw new Error("OPENAI_CREDENTIAL_NOT_CONFIGURED");
      return validateCredential(credential);
    }
    if (!row.ciphertext || !row.nonce || !row.auth_tag) throw new Error("OPENAI_CREDENTIAL_NOT_CONFIGURED");
    try {
      const decipher = createDecipheriv("aes-256-gcm", await this.#vaultKey(), Buffer.from(row.nonce, "base64"));
      decipher.setAAD(Buffer.from(`${AAD_PREFIX}:${row.credential_id}`));
      decipher.setAuthTag(Buffer.from(row.auth_tag, "base64"));
      const credential = Buffer.concat([
        decipher.update(Buffer.from(row.ciphertext, "base64")), decipher.final(),
      ]).toString("utf8");
      if (fingerprint(credential) !== row.key_fingerprint_sha256) throw new Error("OPENAI_CREDENTIAL_INTEGRITY_FAILED");
      return validateCredential(credential);
    } catch {
      throw new Error("OPENAI_CREDENTIAL_INTEGRITY_FAILED");
    }
  }

  #activateRuntime(credential: string): void {
    this.#environment.AI_PROVIDER_API_KEY = credential;
    delete this.#environment.OPENAI_API_KEY;
    this.#environment.AI_MODEL_PROVIDER = "openai";
  }

  async hydrateRuntimeEnvironment(): Promise<boolean> {
    return this.#scope?this.#scope.run(()=>this.#hydrateRuntimeEnvironment()):this.#hydrateRuntimeEnvironment();
  }
  async #hydrateRuntimeEnvironment(): Promise<boolean> {
    const row = await this.#row();
    if (!row || row.status !== "CONNECTED") return false;
    try {
      this.#activateRuntime(await this.#credential(row));
      return true;
    } catch {
      await this.database.query("UPDATE openai_provider_connections SET status='UNKNOWN',provider_error_code='CREDENTIAL_REHYDRATION_FAILED',updated_at=$1 WHERE singleton=true", [this.#now().toISOString()]);
      delete this.#environment.AI_PROVIDER_API_KEY;
      delete this.#environment.OPENAI_API_KEY;
      return false;
    }
  }

  async testConnection(): Promise<OpenAIProviderConnectionStatus> {
    return this.#scope?this.#scope.run(()=>this.#testConnection()):this.#testConnection();
  }
  async #testConnection(): Promise<OpenAIProviderConnectionStatus> {
    assertCloudLicenseReady();
    let row = await this.#row();
    const credential = await this.#credential(row);
    if (!row) {
      const id = randomUUID();
      await this.database.query(`INSERT INTO openai_provider_connections(
        singleton,status,credential_source,credential_id,key_fingerprint_sha256,masked_hint,model_policy,updated_at
      ) VALUES(true,'NOT_CONNECTED','SERVER_ENVIRONMENT',$1,$2,$3,'SYSTEM_ROUTING',$4)`, [
        id, fingerprint(credential), masked(credential), this.#now().toISOString(),
      ]);
      row = await this.#row();
    }
    assertCloudLicenseReady();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.#timeoutMs);
    timeout.unref();
    let state: OpenAIConnectionState = "UNKNOWN";
    let responseId: string | null = null;
    let providerCode: string | null = null;
    let responseBody: any = {};
    try {
      const response = await this.#fetch(this.#endpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: OPENAI_CONNECTION_TEST_MODEL,
          reasoning: { effort: openAIReasoningEffortFor("connection_test") },
          input: "Reply with OK.",
          max_output_tokens: 16,
          store: false,
        }),
        signal: controller.signal,
      });
      responseBody = await readResponseBody(response);
      if (response.ok && typeof responseBody?.id === "string"
        && typeof responseBody?.model === "string"
        && isRequestedOpenAIModel(responseBody.model, OPENAI_CONNECTION_TEST_MODEL)) {
        state = "CONNECTED";
        responseId = safeIdentity(responseBody.id);
      } else if (response.ok && typeof responseBody?.id === "string") {
        state = "PROVIDER_ERROR";
        providerCode = "MODEL_MISMATCH";
      } else {
        ({ state, code: providerCode } = response.ok
          ? { state: "UNKNOWN" as const, code: null }
          : classifyResponse(response.status, responseBody));
      }
    } catch (error) {
      state = error instanceof Error && error.name === "AbortError" ? "NETWORK_ERROR" : "NETWORK_ERROR";
      providerCode = error instanceof Error && safeIdentity((error as NodeJS.ErrnoException).code)
        ? safeIdentity((error as NodeJS.ErrnoException).code) : null;
    } finally {
      clearTimeout(timeout);
    }
    const testedAt = this.#now().toISOString();
    await this.database.query(`UPDATE openai_provider_connections SET status=$1,last_tested_at=$2,
      provider_response_id=$3,provider_error_code=$4,updated_at=$2 WHERE singleton=true`, [state, testedAt, responseId, providerCode]);
    if (state === "CONNECTED") {
      this.#activateRuntime(credential);
      const usage = responseBody?.usage;
      if (usage && Number.isInteger(usage.input_tokens) && Number.isInteger(usage.output_tokens)
        && Number.isInteger(usage.total_tokens)) {
        const cached = Number.isInteger(usage.input_tokens_details?.cached_tokens) ? usage.input_tokens_details.cached_tokens : 0;
        const metrics = { model: typeof responseBody.model === "string" ? responseBody.model : OPENAI_CONNECTION_TEST_MODEL,
          serviceTier: typeof responseBody.service_tier === "string" ? responseBody.service_tier : null,
          inputTokens: usage.input_tokens, cachedInputTokens: cached, outputTokens: usage.output_tokens };
        await new ProviderUsageService(this.database).ingest({
          schemaVersion: "1.0.0", callKey: responseId ? `openai:${responseId}` : `openai-connection-test:${testedAt}`,
          timestamp: testedAt, agentKey: "system-setup", provider: "openai", model: metrics.model,
          reasoningEffort: openAIReasoningEffortFor("connection_test"),
          inputTokens: metrics.inputTokens, cachedInputTokens: metrics.cachedInputTokens,
          outputTokens: metrics.outputTokens, totalTokens: usage.total_tokens,
          estimatedCostUsd: estimateProviderUsageCost(metrics), actualCostUsd: null, billingCurrency: "USD",
          usageCategory: "validation", purpose: "lesson-01-openai-connection-test", taskId: null, campaignId: null,
          outcome: "success", providerResponseId: responseId, origin: "runtime", source: "openai-provider-connection",
        });
      }
    } else {
      delete this.#environment.AI_PROVIDER_API_KEY;
      if (row?.credential_source === "LOCAL_ENCRYPTED_VAULT") delete this.#environment.OPENAI_API_KEY;
    }
    const safe = await this.status();
    assertNoSecrets(safe, "OpenAI provider connection response", [credential]);
    return safe;
  }
}
