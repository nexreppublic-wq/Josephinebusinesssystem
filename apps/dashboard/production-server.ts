import {StudentWhatsAppInstallation} from '../../integrations/whatsapp-cloud/student-installation.js';
import {readCloudReleaseMigrations,verifyCloudStartupSchema} from '../../core/student-update/cloud-startup-schema.js';
import { createHash } from "node:crypto";
import {prepareStudentWhatsAppDelivery,type StudentDeliveryConfiguration} from '../../integrations/whatsapp-cloud/student-delivery.js';
import type {OwnerWhatsAppRuntime} from '../../integrations/whatsapp-cloud/owner-runtime.js';
import type { FCloudJointSession } from "./student-cloud-joint-entry.js";
import { existsSync, realpathSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assertCloudLicenseReady, assertStudentLicense, watchStudentLicense } from "../../student-license.mjs";

import type { ApplicationDatabase } from "../../database/database.js";
import { migrationChecksumMatches } from "../../database/migration-checksum.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { developmentDatabaseDirectory } from "../../database/dev/context.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import { AssetService } from "../../core/assets/asset-service.js";
import { LocalPrivateFilesystemAdapter } from "../../integrations/storage/local-filesystem.adapter.js";
import { createDashboardServer } from "./server.js";
import { loadPreviewOwnerAuthConfig, PreviewOwnerAuth } from "./preview-owner-auth.js";
import { ConfiguredAdvisoryProviderFactory } from "../../core/advisory/providers/configured-advisory-provider.factory.js";
import { OwnerStrategyRunWorker } from "../../core/advisory/workers/owner-strategy-run.worker.js";
import { PreviewOwnerCompanyBrainReviewerAuthorization } from "./portable-company-brain-reviewer-authorization.js";
import { OpenAIProviderConnectionService } from "../../core/provider-connection/openai-provider-connection.service.js";
import {BookingService} from '../../deploy/railway/classroom/booking.js';
import {ClassroomExtensionHost} from '../../deploy/railway/classroom/host.js';
import {BookingAssistantRuntime,StubBookingAssistantProvider} from '../../deploy/railway/classroom/employee-runtime.js';
import {loadExtensionRegistry} from '../../deploy/railway/classroom/registry.js';
import {createCachedReadinessProbe} from './cloud-health.js';
import {HEALTH_READINESS_SQL} from '../../core/student-update/cloud-read-only-query.js';
import {StudentChannelSetup} from './student-channel-setup.js';

const migrationsDirectory = fileURLToPath(new URL("../../database/migrations/", import.meta.url));

export interface ProductionStoragePaths {
  database: string;
  assets: string;
  usageOutbox: string;
}

export function productionStoragePaths(environment: Readonly<Record<string, string | undefined>>): ProductionStoragePaths {
  const entries = [environment.PREVIEW_DB_PATH?.trim(), environment.ASSET_STORAGE_ROOT?.trim(), environment.PROVIDER_USAGE_OUTBOX_ROOT?.trim()];
  if (entries.some(value => !value || !isAbsolute(value))) throw new Error("Production storage paths must be configured as absolute paths.");
  const [database, assets, usageOutbox] = entries.map(value => resolve(value!));
  if (!existsSync(join(database!, "PG_VERSION"))) throw new Error("Production database is missing; refusing to create an empty database.");
  if (!existsSync(assets!) || !existsSync(usageOutbox!)) throw new Error("Production asset or usage storage is missing.");
  const actual = [database!, assets!, usageOutbox!].map(path => realpathSync(path));
  const localDevelopment = existsSync(developmentDatabaseDirectory) ? realpathSync(developmentDatabaseDirectory) : developmentDatabaseDirectory;
  if (actual[0] === localDevelopment || actual.some((path, index) => actual.some((other, otherIndex) => index !== otherIndex && (path === other || path.startsWith(`${other}${sep}`))))) {
    throw new Error("Production storage paths must be separate from the local development database and each other.");
  }
  const publicDirectory = realpathSync(fileURLToPath(new URL("./public/", import.meta.url)));
  if (actual.some(path => path === publicDirectory || path.startsWith(`${publicDirectory}${sep}`))) throw new Error("Private storage cannot be inside the public directory.");
  return { database: database!, assets: assets!, usageOutbox: usageOutbox! };
}

export async function verifyProductionDatabase(database: ApplicationDatabase, assets: LocalPrivateFilesystemAdapter) {
  const expected = (await readdir(migrationsDirectory)).filter(name => name.endsWith(".up.sql")).sort();
  const applied = (await database.query<{ version: string; checksum_sha256: string }>("SELECT version, checksum_sha256 FROM schema_migrations ORDER BY version")).rows;
  if (applied.length !== expected.length) throw new Error("Production database schema does not match this release.");
  for (let index = 0; index < expected.length; index++) {
    const name = expected[index]!;
    const sql = await readFile(join(migrationsDirectory, name), "utf8");
    if (applied[index]?.version !== name.slice(0, -".up.sql".length) || !migrationChecksumMatches(applied[index]?.checksum_sha256 ?? "", sql)) {
      throw new Error("Production database migration checksum mismatch.");
    }
  }
  const references = (await database.query<{ object_key: string; byte_size: number | null; checksum_sha256: string | null }>("SELECT object_key, byte_size, checksum_sha256 FROM asset_references")).rows;
  for (const reference of references) {
    const stored = await assets.metadata(reference.object_key);
    if (reference.byte_size !== null && Number(reference.byte_size) !== stored.byteSize) throw new Error("Production asset size does not match its database record.");
    if (reference.checksum_sha256) {
      const hash = createHash("sha256");
      for await (const chunk of assets.retrieve(reference.object_key)) hash.update(chunk);
      if (reference.checksum_sha256 !== hash.digest("hex")) throw new Error("Production asset checksum does not match its database record.");
    }
  }
  return { migrationCount: applied.length, assetCount: references.length };
}

export function createProductionPreviewServer(database: ApplicationDatabase, auth: PreviewOwnerAuth, assets: AssetService,
  openAIProviderConnection = new OpenAIProviderConnectionService(database), cloudSession?: FCloudJointSession, whatsappRuntime?: OwnerWhatsAppRuntime,whatsappInstallation?:StudentWhatsAppInstallation,classroomHost?:ClassroomExtensionHost,studentMetaAdsWriteRoot?:string,
  studentChannelSetup?:StudentChannelSetup,health?:{liveness:()=>Promise<void>;readiness:()=>Promise<void>}) {
  const dashboard = createDashboardServer(database, assets, {
    productionMode: true,
    ...(whatsappInstallation?{whatsappInstallation}:{}),
    ...(whatsappRuntime?{whatsappChannel:whatsappRuntime.channel}:{}),
    ownerAuthorized: request => auth.authorized(request),
    ...(studentMetaAdsWriteRoot?{studentMetaAdsWriteRoot}:{}),
    ...(studentChannelSetup?{studentChannelSetup,whatsappChannel:()=>studentChannelSetup.channel()}:{}),
    companyBrainReviewerAuthorization: new PreviewOwnerCompanyBrainReviewerAuthorization(database, auth),
    openAIProviderConnection,
    ...(cloudSession ? { cloudConfiguration: cloudSession.configuration(database) } : {}),
  });
  const expectedHost = new URL(auth.config.publicOrigin).host;
  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    try {
      response.setHeader("x-content-type-options", "nosniff");
      response.setHeader("x-frame-options", "DENY");
      response.setHeader("referrer-policy", "no-referrer");
      response.setHeader("strict-transport-security", "max-age=31536000; includeSubDomains");
      response.setHeader("content-security-policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
      response.setHeader("cache-control", "no-store");
      const pathname = new URL(request.url ?? "/", "http://local").pathname;
      if (pathname === "/livez") {
        await health?.liveness();
        response.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        response.end("ok"); return;
      }
      if (pathname === "/healthz") {
        if(health)await health.readiness();else await database.query(HEALTH_READINESS_SQL);
        response.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        response.end("ok"); return;
      }
      if (request.headers.host !== expectedHost) {
        response.writeHead(421, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        response.end("Unexpected host."); return;
      }
      if(pathname==='/webhooks/whatsapp'){
        assertCloudLicenseReady();
        if(studentChannelSetup){await studentChannelSetup.handleWebhook(request,response);return;}
        const current=whatsappInstallation?.runtime??whatsappRuntime;
        if(whatsappInstallation)await whatsappInstallation.assertRuntime();
        if(!current){response.writeHead(409,{'content-type':'application/json'});response.end(JSON.stringify({code:'PRODUCTION_CHANNEL_NOT_CONNECTED'}));return;}
        await current.webhook.handle(request,response);return;
      }
      if (await auth.handle(request, response)) return;
      if (!auth.authorized(request)) { auth.reject(request, response); return; }
      if (classroomHost && await classroomHost.handle(request,response)) return;
      dashboard.emit("request", request, response);
    } catch {
      if (!response.headersSent) {
        response.writeHead(503, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        response.end("Service temporarily unavailable.");
      } else response.destroy();
    }
  });
}

export async function listenWithWorkerCleanup(
  workerController: AbortController,
  workerLoop: Promise<void>,
  listen: () => Promise<void>,
): Promise<void> {
  try {
    await listen();
  } catch (error) {
    workerController.abort();
    await workerLoop.catch(() => undefined);
    throw error;
  }
}

export interface ProductionDashboardOptions {
  whatsAppDelivery?: StudentDeliveryConfiguration;
  cloudSession?: FCloudJointSession;
  studentExtensionParticipants?: Readonly<Record<string, () => Promise<import('../../core/student-update/cloud-writer-registry.js').CloudWriterClosePort>>>;
  auth?: PreviewOwnerAuth;
  listen?: boolean;
  onLicenseInvalid?: (error: unknown) => void;
}
export async function startProductionDashboard(options: ProductionDashboardOptions = {}) {
  const {assertStudentUpdateAdmission}=await import('../../student-update-guard.mjs');
  await assertStudentUpdateAdmission(resolve(import.meta.dirname,'../..'));
  await assertStudentLicense();
  if (process.env.STUDENT_RUNTIME_MODE === "RAILWAY_CLOUD_V1" && !options.cloudSession) throw new Error("CLOUD_JOINT_SESSION_REQUIRED");
  if (process.env.NODE_ENV !== "production") throw new Error("NODE_ENV=production is required.");
  const auth = options.auth ?? new PreviewOwnerAuth(loadPreviewOwnerAuthConfig(process.env));
  const paths = productionStoragePaths(process.env);
  const database = options.cloudSession ? await options.cloudSession.openDatabase(() => PGliteDatabase.persistent(paths.database)) : await PGliteDatabase.persistent(paths.database);
  try {
    const adapter = new LocalPrivateFilesystemAdapter(paths.assets, options.cloudSession ? {run: work => options.cloudSession!.workerScope.run(work)} : undefined);
    const migrations = options.cloudSession ? options.cloudSession.schemaVerification(database) : await verifyCloudStartupSchema(database,await readCloudReleaseMigrations(migrationsDirectory));
    if (options.cloudSession) await options.cloudSession.openUsageOutbox();
    const verified = await verifyProductionDatabase(database, adapter);
    const openAIConnection = options.cloudSession
      ? await options.cloudSession.openProviderVault(database, { environment: process.env })
      : new OpenAIProviderConnectionService(database);
    if (options.cloudSession) await options.cloudSession.openStudentExtensions(options.studentExtensionParticipants ?? {});
    await openAIConnection.hydrateRuntimeEnvironment();
    const port = Number(process.env.DASHBOARD_PORT ?? "3000");
    const host = process.env.DASHBOARD_HOST?.trim() || "127.0.0.1";
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid DASHBOARD_PORT.");
    const channelVaultRoot=join(dirname(paths.database),'private-config','channel-vault-v1');
    const studentChannelSetup=options.cloudSession?new StudentChannelSetup(database,channelVaultRoot,auth.config.publicOrigin,
      work=>options.cloudSession!.coordinator.run(()=>options.cloudSession!.workerScope.run(work)),
      join(dirname(paths.database),'private-config','meta-ads-controlled-write-v1')):undefined;
    const whatsappInstallation=options.whatsAppDelivery||studentChannelSetup?undefined:new StudentWhatsAppInstallation(database,options.cloudSession?.license??{assertReady:assertCloudLicenseReady},process.env,options.cloudSession?()=>options.cloudSession!.workerScope:undefined);
    const channelRuntime=options.whatsAppDelivery?await prepareStudentWhatsAppDelivery(database,options.whatsAppDelivery,options.cloudSession?.license??{assertReady:assertCloudLicenseReady},options.cloudSession?()=>options.cloudSession!.workerScope:undefined):undefined;
    const classroomRoot=resolve(import.meta.dirname,'../..'),booking=options.cloudSession?new BookingService(database,assertCloudLicenseReady):undefined;
    const bookingEmployee=options.cloudSession?(await loadExtensionRegistry(classroomRoot)).flatMap(entry=>entry.employees).find(employee=>employee.id==='booking-assistant'):undefined;
    const classroomHost=options.cloudSession&&booking&&bookingEmployee?await ClassroomExtensionHost.open(classroomRoot,booking,{run:work=>options.cloudSession!.workerScope.run(work)},new BookingAssistantRuntime(database,booking,bookingEmployee,new StubBookingAssistantProvider())):undefined;
    if(options.cloudSession&&!classroomHost)throw new Error('BOOKING_EXTENSION_REQUIRED');
    const workerController = new AbortController();
    let runtimeStopping=false;
    const readinessProbe=createCachedReadinessProbe({check:async()=>{
      if(runtimeStopping||workerController.signal.aborted)throw new Error('CLOUD_RUNTIME_STOPPING');
      const check=async()=>{const result=await database.query(HEALTH_READINESS_SQL);if(result.rows.length!==1)throw new Error('CLOUD_DATABASE_NOT_READY');};
      if(options.cloudSession)await options.cloudSession.coordinator.runReadOnly('HEALTH_READINESS',check);else await check();
    }});
    const readiness=async()=>{if(runtimeStopping||workerController.signal.aborted)throw new Error('CLOUD_RUNTIME_STOPPING');await readinessProbe();};
    const health={liveness:async()=>{if(runtimeStopping)throw new Error('CLOUD_RUNTIME_STOPPING');},readiness};
    const studentMetaAdsWriteRoot=join(dirname(paths.database),'private-config','meta-ads-controlled-write-v1');
    const server = createProductionPreviewServer(database, auth, new AssetService(database, adapter), openAIConnection, options.cloudSession,channelRuntime,whatsappInstallation,classroomHost,studentMetaAdsWriteRoot,studentChannelSetup,health);
    const worker = new OwnerStrategyRunWorker(
      database,
      new ConfiguredAdvisoryProviderFactory(process.env, database),
      { workerId: `production-${process.pid}` },
    );
    assertCloudLicenseReady();
    let workerLoop: Promise<void> = Promise.resolve();
    let channelStart:Promise<void>=Promise.resolve();
    const startWorker = () => { assertCloudLicenseReady(); workerLoop = worker.start(workerController.signal);channelStart=whatsappInstallation?whatsappInstallation.start():channelRuntime?.start()??Promise.resolve();channelStart.catch(()=>{workerController.abort();void stop().catch(()=>{process.exitCode=1;});}); };
    if (options.cloudSession) {
      options.cloudSession.deferStart(startWorker);
      await options.cloudSession.registerWorkers(async () => {
        let settled = false;
        return { pause: async () => { workerController.abort(); await channelRuntime?.stop();await whatsappInstallation?.stop();await studentChannelSetup?.stop(); }, close: async () => { await channelStart; await channelRuntime?.stop();await whatsappInstallation?.stop();await studentChannelSetup?.stop(); await workerLoop; settled = true; }, assertClosed: async () => { if (!settled) throw new Error('CLOUD_WORKER_NOT_CLOSED'); } };
      });
      worker.options.operationScope = options.cloudSession.workerScope;
      worker.options.readOnlyOperation = (queryId,work) => options.cloudSession!.coordinator.runReadOnly(queryId,work);
    }
    await whatsappInstallation?.initialize();
    await studentChannelSetup?.initialize();
    if(!options.cloudSession)startWorker();
    let stopLicenseWatch = () => {};
    let shutdown: Promise<void> | undefined;
    const stop = () => {
      if (shutdown) return shutdown;
      runtimeStopping=true;
      stopLicenseWatch();
      workerController.abort();
      shutdown = (async () => {
        const results = await Promise.allSettled([
          server.listening ? new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())) : Promise.resolve(),
          workerLoop,
          channelStart.then(async()=>{await channelRuntime?.stop();await whatsappInstallation?.stop();await studentChannelSetup?.stop();}),
        ]);
        await database.close();
        if (results.some(result => result.status === "rejected")) throw new Error("Production shutdown failed.");
      })();
      return shutdown;
    };
    if (options.listen !== false) stopLicenseWatch = watchStudentLicense(error => {
      if (options.onLicenseInvalid) { options.onLicenseInvalid(error); return; }
      void stop().finally(() => { process.exitCode = 1; }).catch(() => undefined);
    });
    if (options.listen !== false) await listenWithWorkerCleanup(workerController, workerLoop, () =>
      new Promise<void>((done, reject) => {
        server.once("error", reject);
        server.listen(port, host, done);
      }),
    ).catch(error => { stopLicenseWatch(); throw error; });
    console.log(`Production Preview ready; migrations=${verified.migrationCount}, newlyApplied=${migrations.applied.length}, assets=${verified.assetCount}`);
    return {
      stop,
      pauseWorkers: async () => { workerController.abort(); await channelRuntime?.stop();await whatsappInstallation?.stop();await studentChannelSetup?.stop(); },
      handleRequest: (request: IncomingMessage, response: ServerResponse) => { server.emit("request", request, response); },
      health: readiness,
    };
  } catch (error) {
    await database.close();
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void startProductionDashboard().then(runtime => {
    const stop = () => { void runtime.stop().catch(() => { process.exitCode = 1; }); };
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
  }).catch(error => {
    console.error(error instanceof Error ? error.message : "Production startup failed.");
    process.exitCode = 1;
  });
}
