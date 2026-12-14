import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";

import { listenWithWorkerCleanup } from "../../apps/dashboard/production-server.js";
import type { AdvisoryProviderFactory } from "../../core/advisory/providers/advisory-provider.adapter.js";
import { OwnerStrategyRunWorker } from "../../core/advisory/workers/owner-strategy-run.worker.js";
import type { ApplicationDatabase } from "../../database/database.js";

function idleWorker(idlePollMs: number): OwnerStrategyRunWorker {
  const providerFactory = {
    create: () => { throw new Error("Provider must not be created while the worker is idle."); },
  } satisfies AdvisoryProviderFactory;
  return new OwnerStrategyRunWorker(
    {} as ApplicationDatabase,
    providerFactory,
    { workerId: "lifecycle-test", idlePollMs },
  );
}

function stubIdleCycle(
  worker: OwnerStrategyRunWorker,
  onPoll: () => void = () => undefined,
): void {
  worker.runOnce = async () => {
    onPoll();
    return {
      claimed: false,
      runId: null,
      status: "IDLE",
      recoveredExpiredLease: false,
    };
  };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Lifecycle test timed out.");
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

test("persistent idle polling cleans each abort listener before the next poll", async () => {
  const controller = new AbortController();
  const worker = idleWorker(1);
  const listenerCounts: number[] = [];
  let polls = 0;
  stubIdleCycle(worker, () => {
    polls += 1;
    listenerCounts.push(getEventListeners(controller.signal, "abort").length);
    if (polls >= 60) controller.abort();
  });

  await worker.start(controller.signal);

  assert.equal(polls, 60);
  assert.deepEqual(new Set(listenerCounts), new Set([0]));
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("a normally completed idle timeout removes its abort listener", async () => {
  const controller = new AbortController();
  const worker = idleWorker(5);
  const listenerCounts: number[] = [];
  let polls = 0;
  stubIdleCycle(worker, () => {
    polls += 1;
    listenerCounts.push(getEventListeners(controller.signal, "abort").length);
    if (polls === 2) controller.abort();
  });

  await worker.start(controller.signal);

  assert.deepEqual(listenerCounts, [0, 0]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("abort during an idle wait stops promptly and cleans timer/listener work", async () => {
  const controller = new AbortController();
  const worker = idleWorker(60_000);
  let polls = 0;
  stubIdleCycle(worker, () => { polls += 1; });
  const running = worker.start(controller.signal);
  await waitFor(() => getEventListeners(controller.signal, "abort").length === 1);

  controller.abort();
  await Promise.race([
    running,
    new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error("Worker did not stop promptly.")), 250)),
  ]);
  const stoppedAt = polls;
  await new Promise<void>((resolve) => setTimeout(resolve, 20));

  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  assert.equal(polls, stoppedAt);
});

test("production listen failure aborts and fully stops the started worker", async () => {
  const controller = new AbortController();
  const worker = idleWorker(60_000);
  stubIdleCycle(worker);
  const workerLoop = worker.start(controller.signal);
  await waitFor(() => getEventListeners(controller.signal, "abort").length === 1);

  await assert.rejects(
    () => listenWithWorkerCleanup(
      controller,
      workerLoop,
      async () => { throw new Error("SIMULATED_LISTEN_FAILURE"); },
    ),
    /SIMULATED_LISTEN_FAILURE/,
  );

  assert.equal(controller.signal.aborted, true);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  await workerLoop;
});

test("successful production listen leaves the worker running unchanged", async () => {
  const controller = new AbortController();
  const worker = idleWorker(60_000);
  stubIdleCycle(worker);
  const workerLoop = worker.start(controller.signal);
  await waitFor(() => getEventListeners(controller.signal, "abort").length === 1);

  let listened = false;
  await listenWithWorkerCleanup(controller, workerLoop, async () => {
    listened = true;
  });

  assert.equal(listened, true);
  assert.equal(controller.signal.aborted, false);
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);

  controller.abort();
  await workerLoop;
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});
