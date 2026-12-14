import { randomUUID } from "node:crypto";
import { assertCloudLicenseReady } from "../../../student-license.mjs";

import type { ApplicationDatabase } from "../../../database/database.js";
import type { TemporaryCompanyBrainCertificationProjectionSetV1 } from "../../../schemas/advisory/v1/temporary-company-brain-certification.schema.js";
import type { AdvisoryProviderFactory } from "../providers/advisory-provider.adapter.js";
import {
  OwnerStrategyWorkerRepository,
  type HumanRetryRequest,
  type HumanRetryResult,
} from "../repositories/owner-strategy-worker.repository.js";
import { OwnerStrategyExecutionService } from "../services/owner-strategy-execution.service.js";
import { OwnerStrategyChatDeliveryService } from "../services/owner-strategy-chat-delivery.service.js";
import type {RuntimeOperationScope} from '../../agent-runtime/operation-scope.js';
import type {CloudReadOnlyQueryId} from '../../student-update/cloud-read-only-query.js';

export interface OwnerStrategyWorkerOptions {
  operationScope?: RuntimeOperationScope;
  readOnlyOperation?: <T>(queryId:CloudReadOnlyQueryId,work:()=>Promise<T>)=>Promise<T>;
  workerId?: string;
  leaseDurationMs?: number;
  leaseRenewalMs?: number;
  idlePollMs?: number;
  now?: () => string;
  generateId?: () => string;
  certificationTemporaryCompanyBrain?: TemporaryCompanyBrainCertificationProjectionSetV1 | null;
}

export interface OwnerStrategyWorkerCycleResult {
  claimed: boolean;
  runId: string | null;
  status: "IDLE" | "SUCCEEDED" | "FAILED" | "UNKNOWN_PROVIDER_OUTCOME";
  recoveredExpiredLease: boolean;
}

export class OwnerStrategyRunWorker {
  readonly workerId: string;
  readonly leaseDurationMs: number;
  readonly leaseRenewalMs: number;
  readonly idlePollMs: number;
  readonly now: () => string;
  readonly repository: OwnerStrategyWorkerRepository;

  constructor(
    readonly database: ApplicationDatabase,
    readonly providerFactory: AdvisoryProviderFactory,
    readonly options: OwnerStrategyWorkerOptions = {},
  ) {
    this.workerId = options.workerId ?? `owner-strategy-worker-${randomUUID()}`;
    this.leaseDurationMs = options.leaseDurationMs ?? 120_000;
    this.leaseRenewalMs = options.leaseRenewalMs ?? 30_000;
    this.idlePollMs = options.idlePollMs ?? 1_000;
    this.now = options.now ?? (() => new Date().toISOString());
    this.repository = new OwnerStrategyWorkerRepository(database, options.generateId);
    if (this.leaseRenewalMs >= this.leaseDurationMs) {
      throw new Error("Owner Strategy lease renewal must occur before lease expiry.");
    }
  }

  async runOnce(): Promise<OwnerStrategyWorkerCycleResult> {
    if(this.options.readOnlyOperation&&!await this.options.readOnlyOperation('OWNER_STRATEGY_READY_WORK',()=>this.repository.hasReadyWork(this.now())))
      return {claimed:false,runId:null,status:'IDLE',recoveredExpiredLease:false};
    return this.options.operationScope?this.options.operationScope.run(()=>this.#runOnce()):this.#runOnce();
  }
  async #runOnce(): Promise<OwnerStrategyWorkerCycleResult> {
    assertCloudLicenseReady();
    const pendingDelivery = await new OwnerStrategyChatDeliveryService(
      this.database,
      this.now,
      this.options.generateId,
    ).deliverNextReady();
    if (pendingDelivery) {
      return { claimed: true, runId: pendingDelivery.runId, status: "SUCCEEDED", recoveredExpiredLease: false };
    }
    const claim = await this.repository.claimNext(
      this.workerId,
      this.now(),
      this.leaseDurationMs,
    );
    if (!claim) {
      return { claimed: false, runId: null, status: "IDLE", recoveredExpiredLease: false };
    }
    if (await this.repository.reconcileInterruptedProviderCall(
      claim.runId,
      claim.sessionId,
      claim.leaseOwner,
      this.now(),
    )) {
      return {
        claimed: true,
        runId: claim.runId,
        status: "UNKNOWN_PROVIDER_OUTCOME",
        recoveredExpiredLease: claim.recoveredExpiredLease,
      };
    }

    let renewalFailure: unknown = null;
    let renewalActive = false;
    const heartbeat = setInterval(() => {
      if (renewalActive || renewalFailure) return;
      renewalActive = true;
      void this.repository.renewLease(
        claim.runId,
        claim.leaseOwner,
        this.now(),
        this.leaseDurationMs,
      ).then((renewed) => {
        if (!renewed) renewalFailure = new Error("OWNER_STRATEGY_WORKER_LEASE_LOST");
      }).catch((error: unknown) => { renewalFailure = error; }).finally(() => { renewalActive = false; });
    }, this.leaseRenewalMs);
    heartbeat.unref?.();
    try {
      if (renewalFailure) throw renewalFailure;
      const completed = await new OwnerStrategyExecutionService(
        this.database,
        this.providerFactory,
        this.now,
        this.options.generateId,
        this.options.certificationTemporaryCompanyBrain ?? null,
      ).executeClaimedRun(claim.runId, claim.leaseOwner);
      assertCloudLicenseReady();
      await new OwnerStrategyChatDeliveryService(
        this.database,
        this.now,
        this.options.generateId,
      ).deliverSucceededRun(completed.sessionId, completed.runId);
      return {
        claimed: true,
        runId: claim.runId,
        status: "SUCCEEDED",
        recoveredExpiredLease: claim.recoveredExpiredLease,
      };
    } catch (error) {
      const state = await this.database.query<{ status: OwnerStrategyWorkerCycleResult["status"] }>(
        "SELECT status FROM owner_strategy_runs WHERE run_id=$1",
        [claim.runId],
      );
      if (state.rows[0]?.status === "SUCCEEDED") throw error;
      return {
        claimed: true,
        runId: claim.runId,
        status: state.rows[0]?.status ?? "FAILED",
        recoveredExpiredLease: claim.recoveredExpiredLease,
      };
    } finally {
      clearInterval(heartbeat);
    }
  }

  async requestHumanRetry(input: HumanRetryRequest): Promise<HumanRetryResult> {
    return this.repository.requestHumanRetry(input, this.now());
  }

  async #waitForNextPoll(signal: AbortSignal): Promise<void> {
    await new Promise<void>((resolve) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timeout !== undefined) clearTimeout(timeout);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) {
        finish();
        return;
      }
      timeout = setTimeout(finish, this.idlePollMs);
    });
  }

  async start(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let claimed = false;
      try {
        claimed = (await this.runOnce()).claimed;
      } catch {
        // A transient database/claim failure must not terminate the persistent
        // worker. No provider call is retried here; the next poll only attempts
        // a new atomic database claim.
      }
      if (claimed) continue;
      await this.#waitForNextPoll(signal);
    }
  }
}
