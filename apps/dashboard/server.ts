import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {randomUUID} from "node:crypto";
import {safeLocalDiscussionFailureCode} from "../../core/collaboration/discussion-failure-code.js";
import {safeExecutionTrace} from "../../core/collaboration/safe-execution-trace.js";
import {formalWorkflowFailureDiagnostic} from "../../core/collaboration/formal-workflow-failure.js";
import {FormalWorkflowRetryCsrfStore,FormalWorkflowTaskRetryError,exactSameOriginFormalRetry} from "../../core/collaboration/formal-workflow-task-retry.service.js";
import {existsSync} from "node:fs";
import {readCloudReleaseMigrations,verifyCloudStartupSchema} from "../../core/student-update/cloud-startup-schema.js";
import { resolve } from "node:path";
import { assertStudentLicense, assertCloudLicenseReady, watchStudentLicense, createStudentRequestLicenseGate } from "../../student-license.mjs";

import { z, ZodError } from "zod";
import { AssetService } from '../../core/assets/asset-service.js';
import { LocalPrivateFilesystemAdapter } from '../../integrations/storage/local-filesystem.adapter.js';
import { assetHttp } from './asset-http.js';
import {assetErrorDetail} from '../../core/assets/asset-errors.js';
import {assetErrorText} from './public/asset-errors.js';
import {AdsAssetSelectionService} from '../../core/assets/ads-asset-selection.service.js';
import {metaHttp} from './meta-http.js';
import { SalesHttpController } from './sales-http.js';
import { SalesPlaybookCommandError, SalesPlaybookHttpController } from './sales-playbook-http.js';
import { SalesCommandError } from '../../integrations/sales-consultant/command-bridge.js';

import type { ApplicationDatabase } from "../../database/database.js";
import { developmentDatabaseDirectory,openDevelopmentDatabase } from "../../database/dev/context.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { ConfiguredAgentExecutor, type OrchestratedAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { AiTeamInputError } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import { DashboardDataService, DashboardNotFoundError, salesStatusWithWhatsAppMode } from "./dashboard-data.service.js";
import {systemHealth} from './system-health.js';
import { DeploymentConfigurationService } from "../../core/deployment-config/configuration.js";
import { MissingInputService, missingInputValidationHints } from "../../core/missing-input/missing-input.service.js";
import { initializeCapturedMissingInput,capturedMissingInputView,provideCapturedMissingInput,ArchivedValidationFixtureError } from "./missing-input-validation.js";
import { ConfiguredAdvisoryProviderFactory } from "../../core/advisory/providers/configured-advisory-provider.factory.js";
import { OwnerStrategyRunWorker } from "../../core/advisory/workers/owner-strategy-run.worker.js";
import type { CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { CompanyBrainHttpController } from "./company-brain-http.js";
import { companyBrainEditorHttp } from "./company-brain-editor-http.js";
import { RequestCompanyBrainReviewerAuthorization } from "./portable-company-brain-reviewer-authorization.js";
import { OpenAIProviderConnectionService } from "../../core/provider-connection/openai-provider-connection.service.js";
import { openAIProviderHttp } from "./openai-provider-http.js";
import { AgentWorkingPreferenceService } from "../../core/working-preferences/agent-working-preference.service.js";
import {StudentPersonalizationService} from '../../core/working-preferences/student-personalization.service.js';
import {STUDENT_MODEL_CATALOG,StudentAgentIds,studentDefaultModel} from '../../core/provider-connection/student-model-catalog.js';
import { ProductionCrmReadService } from "../../core/crm/production-crm-read.service.js";
import { OwnerSalesReadService } from "./owner-sales-read.service.js";
import { customerHttp } from "./customer-http.js";
import { ConfiguredIndividualAgentDiscussionService, type IndividualAgentDiscussionPort } from "../../core/collaboration/individual-agent-discussion.service.js";
import type { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { whatsappDashboardHttp } from "./whatsapp-channel-http.js";
import {studentUpdateCenterStatus} from '../../core/student-update/update-center-status.js';
import {assertStudentUpdateAdmission} from '../../student-update-guard.mjs';
import type {StudentUpdateCenter} from '../../core/student-update/update-center.js';
import {configuredStudentUpdateCenter} from '../../core/student-update/configured-update-center.js';

async function readJson(request: IncomingMessage, limit=50_000): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > limit) throw new Error("Request is too large.");
  }
  return body ? JSON.parse(body) : {};
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

function spaFallbackAllowed(path: string): boolean {
  if (path === "/") return true;
  const finalSegment = path.split("/").at(-1) ?? "";
  return finalSegment.length > 0 && !finalSegment.includes(".");
}

import {StudentWhatsAppInstallation} from '../../integrations/whatsapp-cloud/student-installation.js';
import {studentWhatsAppInstallationHttp} from './whatsapp-installation-http.js';
import {studentMetaAdsWriteHttp,StudentMetaAdsWriteRuntimeRegistry} from './student-meta-ads-write-http.js';
import {classifyCloudRequest,strictUuid,type CloudRequestAdmission} from './cloud-request-admission.js';
import {dashboardStaticAssets,type FrozenStaticAssetCatalog} from './static-assets.js';
import {ownerChannelVaultHttp} from './owner-channel-vault-http.js';
import {ownerMetaAdsVaultHttp} from './owner-meta-ads-vault-http.js';
import type {StudentChannelSetup} from './student-channel-setup.js';
export interface DashboardServerOptions {
  whatsappInstallation?:StudentWhatsAppInstallation;
  studentUpdates?:StudentUpdateCenter;
  productionMode?: boolean;
  cloudConfiguration?: import("../../core/deployment-config/student-cloud-contract.js").StudentCloudConfigurationContract;
  staticAssets?:FrozenStaticAssetCatalog;
  ownerAuthorized?: (request: IncomingMessage) => boolean;
  studentMetaAdsWriteRoot?: string;
  studentChannelSetup?: StudentChannelSetup;
  companyBrainReviewerAuthorization?: CompanyBrainReviewerAuthorizationPort;
  openAIProviderConnection?: OpenAIProviderConnectionService;
  individualDiscussion?: IndividualAgentDiscussionPort;
  agentExecutor?:OrchestratedAgentExecutor;
  // Supplied only by an explicitly certified production-channel composition root.
  whatsappChannel?: WhatsAppDashboardChannelService | (() => WhatsAppDashboardChannelService | undefined);
}

export function createDashboardServer(database: ApplicationDatabase, assets = new AssetService(database,new LocalPrivateFilesystemAdapter(resolve(process.env.ASSET_STORAGE_ROOT?.trim() || 'storage/private-assets'))), options:DashboardServerOptions={}) {
  if(options.cloudConfiguration && (!options.productionMode || !options.ownerAuthorized))throw new Error("CLOUD_AUTHENTICATED_COMPOSITION_REQUIRED");
  if(options.cloudConfiguration && options.cloudConfiguration.db!==database)throw new Error("CLOUD_CONFIGURATION_DATABASE_MISMATCH");
  const assetRoutes=assetHttp(assets,new AdsAssetSelectionService(database,assets),options.ownerAuthorized);
  const metaRoutes=metaHttp(database,{
    ...(options.ownerAuthorized?{ownerAuthorized:options.ownerAuthorized}:{}),
    ...(options.studentChannelSetup?{ownerMetaAdsManager:()=>options.studentChannelSetup!.metaManager()}:{}),
  });
  const salesRoutes=new SalesHttpController(database);
  const salesPlaybooks=new SalesPlaybookHttpController(database);
  const ownerSales = new OwnerSalesReadService(database, options.whatsappChannel);
  const channelOwner=options.ownerAuthorized??(request=>['localhost','127.0.0.1'].includes((request.headers.host??'').split(':')[0]!)&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.socket.remoteAddress??''));
  const installationRoutes=studentWhatsAppInstallationHttp(options.whatsappInstallation,channelOwner);
  const companyBrainAuthorization = options.companyBrainReviewerAuthorization
    ?? new RequestCompanyBrainReviewerAuthorization(
      database,
      request => options.productionMode ? Boolean(options.ownerAuthorized?.(request)) : true,
      options.productionMode ? "preview-owner" : "local-student-owner",
    );
  const companyBrainRoutes = new CompanyBrainHttpController(database, companyBrainAuthorization);
  const companyBrainEditorRoutes = companyBrainEditorHttp(database, companyBrainAuthorization);
  const openAIConnection = options.openAIProviderConnection ?? new OpenAIProviderConnectionService(database);
  const openAIRoutes = openAIProviderHttp(openAIConnection, options.ownerAuthorized);
  const workingPreferences = new AgentWorkingPreferenceService(database);
  const crm = new ProductionCrmReadService(database);
  const service = new DashboardDataService(
    database,
    () => new Date().toISOString(),
    options.agentExecutor??new ConfiguredAgentExecutor(database,process.env,{category:options.productionMode?"business":"preview",purpose:options.productionMode?"owner-uat-dashboard":"dashboard-local-preview"}),
    options.individualDiscussion ?? new ConfiguredIndividualAgentDiscussionService(database, process.env),
    options.cloudConfiguration,
    // Student cloud only: the home Sales card reads the live Sales status and the WhatsApp Vault mode.
    options.productionMode&&options.studentChannelSetup?async()=>{
      const [sales,waba]=await Promise.all([ownerSales.status(),options.studentChannelSetup!.wabaStatus()]);
      return salesStatusWithWhatsAppMode(sales,waba);
    }:undefined,
  );
  const formalRetryCsrf=new FormalWorkflowRetryCsrfStore();
  const requestLicenseReady=createStudentRequestLicenseGate();
  const staticAssets=options.staticAssets??dashboardStaticAssets;
  const studentChannelRoutes=options.studentChannelSetup?ownerChannelVaultHttp({
    status:()=>options.studentChannelSetup!.wabaStatus(),
    publicOrigin:options.studentChannelSetup.publicOrigin,
    enableReceiveOnly:()=>options.studentChannelSetup!.wabaMutate(()=>options.studentChannelSetup!.wabaManager.enableReceiveOnly()),
    enableControlledHuman:value=>options.studentChannelSetup!.wabaMutate(()=>options.studentChannelSetup!.wabaManager.enableControlledHuman(value)),
    enableControlledAi:value=>options.studentChannelSetup!.wabaMutate(()=>options.studentChannelSetup!.wabaManager.enableControlledAi(value)),
    enableAllCustomersAi:()=>options.studentChannelSetup!.wabaMutate(()=>options.studentChannelSetup!.wabaManager.enableAllCustomersAi()),
    budgetStatus:()=>options.studentChannelSetup!.wabaManager.budgetStatus(),
    setDailyAiBudget:value=>options.studentChannelSetup!.mutate(()=>options.studentChannelSetup!.wabaManager.setDailyAiBudget(value)),
    recoverBudgetVerifiedNoHttp:value=>options.studentChannelSetup!.wabaMutate(()=>options.studentChannelSetup!.wabaManager.recoverBudgetVerifiedNoHttp(value)),
    createOwnerBinding:()=>options.studentChannelSetup!.wabaMutate(()=>options.studentChannelSetup!.wabaManager.createOwnerBinding()),
    disable:()=>options.studentChannelSetup!.emergencyDisableWaba(),
    saveCredentials:value=>options.studentChannelSetup!.mutate(()=>options.studentChannelSetup!.saveWabaCredentials(value)),
    rotateAccessToken:value=>options.studentChannelSetup!.wabaMutate(()=>options.studentChannelSetup!.wabaManager.rotateAccessToken(value)),
  }):undefined;
  const studentMetaVaultRoutes=options.studentChannelSetup?ownerMetaAdsVaultHttp({
    manager:()=>options.studentChannelSetup!.metaManager(),publicOrigin:options.studentChannelSetup.publicOrigin,
    status:()=>options.studentChannelSetup!.metaStatus(),
    saveCredentials:value=>options.studentChannelSetup!.saveMetaCredentials(value),
    runMutation:work=>options.studentChannelSetup!.mutate(work),
  }):undefined;
  const customerRoutes=customerHttp(database,request=>options.productionMode?Boolean(options.ownerAuthorized?.(request)):true);
  const studentMetaWriteRoot=options.studentChannelSetup
    ?options.studentChannelSetup.controlledWriteRoot
    :options.studentMetaAdsWriteRoot;
  const studentMetaWriteInput=studentMetaWriteRoot?{database,root:studentMetaWriteRoot,
    publicOrigin:process.env.PREVIEW_PUBLIC_ORIGIN??'',ownerActor:'student-workspace-owner',
    ...(options.studentChannelSetup?{encryptedReadManager:()=>options.studentChannelSetup!.metaManager(false),runOperation:<T>(work:()=>Promise<T>)=>options.studentChannelSetup!.mutate(work)}:{})}:undefined;
  // One registry: the write page and the Ads Center status read the same runtime.
  const studentMetaWriteRegistry=studentMetaWriteInput?new StudentMetaAdsWriteRuntimeRegistry(studentMetaWriteInput):undefined;
  const studentMetaWriteRoutes=studentMetaWriteInput?studentMetaAdsWriteHttp({...studentMetaWriteInput,runtimeRegistry:studentMetaWriteRegistry!}):undefined;
  const handle = async (request:IncomingMessage,response:ServerResponse,admission:CloudRequestAdmission) => {
    const traceRequestId=randomUUID();response.setHeader("x-nexrep-request-id",traceRequestId);
    try {
      if(options.cloudConfiguration && !options.ownerAuthorized!(request))return sendJson(response,403,{code:"CLOUD_OWNER_AUTH_REQUIRED"});
      try { if(options.cloudConfiguration)options.cloudConfiguration.gate.license.assertReady();else await requestLicenseReady(); }
      catch(error) { const blockedReason=safeLocalDiscussionFailureCode(error);if(request.url==='/api/ask')await safeExecutionTrace({requestId:traceRequestId,error,httpStatus:403,workflowState:'LICENSE_BLOCKED'});return sendJson(response,403,{error:"Student license activation or refresh required.",code:"STUDENT_LICENSE_REQUIRED",blockedReason,requestId:traceRequestId}); }
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;
      if (options.productionMode && (path === "/api/missing-input-validation" || path === "/api/security/status" || path.startsWith("/api/cleanup/"))) {
        return sendJson(response,404,{error:"Not found"});
      }
      if (["POST","PUT","PATCH","DELETE"].includes(request.method??"")) {
        const origin=request.headers.origin;
        if(origin&&new URL(origin).host!==request.headers.host) return sendJson(response,403,{error:"Cross-origin changes are not allowed."});
        if(request.headers["sec-fetch-site"]==="cross-site") return sendJson(response,403,{error:"Cross-site changes are not allowed."});
      }
      if (request.method === "GET" && path === "/api/config") return sendJson(response, 200, await service.config(request.headers["x-nexrep-config-version"]));
      if(studentChannelRoutes&&await studentChannelRoutes(request,response,url))return;
      if(studentMetaVaultRoutes&&await studentMetaVaultRoutes(request,response,url))return;
      if(studentMetaWriteRoutes&&await studentMetaWriteRoutes(request,response,url))return;
      if(await customerRoutes(request,response,url))return;
      if(path==='/api/student-updates'){
        if(request.method==='GET')return sendJson(response,200,options.studentUpdates?await options.studentUpdates.status():studentUpdateCenterStatus());
        if(request.method!=='POST'||!options.studentUpdates)return sendJson(response,405,{code:'UPDATE_APPLY_NOT_AVAILABLE'});
        const action=z.object({action:z.enum(['check','prepare','apply','handoff']),revision:z.number().int().nonnegative(),backupSha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),confirmed:z.boolean().optional()}).strict().parse(await readJson(request,4096));
        try{return sendJson(response,200,action.action==='check'?await options.studentUpdates.check(action.revision):action.action==='handoff'?await options.studentUpdates.externalHandoff(action.revision):action.action==='prepare'?await options.studentUpdates.prepare(action.revision):await options.studentUpdates.apply(action.revision,action.backupSha256??'',action.confirmed===true));}
        catch(e){const code=e instanceof Error&&/^[A-Z0-9_]+$/.test(e.message)?e.message:'UPDATE_REQUIRES_REVIEW';return sendJson(response,409,{code});}
      }
      if(await installationRoutes(request,response,url))return;
      if(path==='/webhooks/whatsapp'&&options.studentChannelSetup){await options.studentChannelSetup.handleWebhook(request,response);return;}
      if(path==='/webhooks/whatsapp'&&options.whatsappInstallation){await options.whatsappInstallation.assertRuntime();await options.whatsappInstallation.runtime!.webhook.handle(request,response);return;}
      if(path.startsWith('/api/sales-channel/')&&options.whatsappInstallation?.runtime)await options.whatsappInstallation.assertRuntime();
      const dashboardChannel=typeof options.whatsappChannel==='function'?options.whatsappChannel():options.whatsappChannel;
      if(await whatsappDashboardHttp(options.whatsappInstallation?.runtime?.channel??options.studentChannelSetup?.channel()??dashboardChannel,channelOwner)(request,response,url))return;
      if (request.method === "GET" && path === "/api/sales/status") return sendJson(response,200,options.productionMode?await ownerSales.status():salesRoutes.status());
      if (request.method === "GET" && path === "/api/sales/leads") return sendJson(response,200,options.productionMode?await ownerSales.leads():await salesRoutes.leads());
      if (request.method === "GET" && path === "/api/sales/handoffs") return sendJson(response,200,options.productionMode?await ownerSales.handoffs():await salesRoutes.handoffs());
      if (request.method === "GET" && path === "/api/crm") return sendJson(response,200,await crm.list());
      const crmMatch=path.match(/^\/api\/crm\/([^/]+)$/);
      if(request.method==="GET"&&crmMatch?.[1]){
        const record=await crm.detail(decodeURIComponent(crmMatch[1]));
        return record?sendJson(response,200,record):sendJson(response,404,{error:"CRM record not found."});
      }
      if (request.method === "POST" && path === "/api/sales/demo") return options.productionMode
        ? sendJson(response,404,{error:"Local Sales Preview is not available in Owner UAT."})
        : sendJson(response,200,await salesRoutes.demo(await readJson(request)));
      const workflowActor = options.productionMode ? "production-workspace-owner" : "local-student-owner";
      const workflowMutationAuthorized = () => options.ownerAuthorized
        ? Boolean(options.ownerAuthorized(request))
        : ["localhost", "127.0.0.1"].includes((request.headers.host ?? "").split(":")[0]!)
          && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "")
          && request.headers["sec-fetch-site"] !== "cross-site";
      if(path==='/api/student-personalization'){
        if(!workflowMutationAuthorized())return sendJson(response,403,{error:'Workspace owner access required.'});
        const personal=new StudentPersonalizationService(database);
        if(request.method==='GET'){const snap=await personal.view();return sendJson(response,200,{revision:snap.revision,personalization:snap.personalization,catalog:STUDENT_MODEL_CATALOG,defaults:Object.fromEntries(StudentAgentIds.map(id=>[id,studentDefaultModel(id)])),accountAccess:'NOT_VERIFIED'});}
        if(request.method!=='PUT')return sendJson(response,405,{error:'Method not allowed.'});
        const revision=z.number().int().positive();
        const input=z.discriminatedUnion('action',[
          z.object({action:z.literal('model'),agentId:z.enum(StudentAgentIds),modelId:z.string().max(100),acceptedCostNotice:z.literal(true),expectedRevision:revision}).strict(),
          z.object({action:z.literal('restore-models'),expectedRevision:revision}).strict(),
          z.object({action:z.literal('memory'),agentId:z.enum(['marketing-manager','brand-ambassador','ads-specialist','sales-consultant']),id:z.uuid(),value:z.string().max(30).optional(),deleted:z.boolean().optional(),expectedRevision:revision}).strict(),
        ]).parse(await readJson(request));
        if(request.method==='PUT'&&input.action==='model')return sendJson(response,200,await personal.chooseModel(input));
        if(request.method==='PUT'&&input.action==='restore-models')return sendJson(response,200,await personal.restoreModels(input.expectedRevision));
        if(request.method==='PUT'&&input.action==='memory')return sendJson(response,200,await personal.editMemory({agentId:input.agentId,id:input.id,expectedRevision:input.expectedRevision,...(input.value===undefined?{}:{value:input.value}),...(input.deleted===undefined?{}:{deleted:input.deleted})}));
        return sendJson(response,400,{error:'Unsupported personalization action.'});
      }
      if (request.method === "GET" && path === "/api/working-preferences") return sendJson(response,200,await workingPreferences.list(url.searchParams.get("agentId")));
      if (request.method === "POST" && path.startsWith("/api/working-preference") && !workflowMutationAuthorized()) {
        return sendJson(response,403,{error:"Workspace owner confirmation is required."});
      }
      if (request.method === "POST" && path === "/api/working-preferences") return sendJson(response,201,await workingPreferences.create(await readJson(request)));
      const preferenceMatch=path.match(/^\/api\/working-preferences\/([0-9a-f-]+)\/(revise|disable|delete)$/i);
      if(request.method==="POST"&&preferenceMatch?.[1]&&preferenceMatch[2]){
        if(preferenceMatch[2]==="revise")return sendJson(response,201,await workingPreferences.revise(preferenceMatch[1],await readJson(request)));
        return sendJson(response,201,await workingPreferences.changeStatus(preferenceMatch[1],preferenceMatch[2]==="disable"?"DISABLED":"DELETED",await readJson(request)));
      }
      const proposalMatch=path.match(/^\/api\/working-preference-proposals\/([0-9a-f-]+)\/(confirm|reject)$/i);
      if(request.method==="POST"&&proposalMatch?.[1]&&proposalMatch[2]){
        return sendJson(response,200,proposalMatch[2]==="confirm"
          ?await workingPreferences.confirmProposal(proposalMatch[1],await readJson(request))
          :await workingPreferences.rejectProposal(proposalMatch[1]));
      }
      if (request.method === "GET" && path === "/api/sales/workflows") return sendJson(response,200,await salesRoutes.workflowWorkspace());
      if (request.method === "POST" && path.startsWith("/api/sales/workflows") && !workflowMutationAuthorized()) {
        return sendJson(response,403,{error:"Workspace owner approval is required."});
      }
      if (request.method === "POST" && path === "/api/sales/workflows") {
        return sendJson(response,201,await salesRoutes.createWorkflowDraft(await readJson(request),workflowActor));
      }
      if (request.method === "POST" && path === "/api/sales/workflows/reset") {
        return sendJson(response,200,await salesRoutes.resetWorkflow(workflowActor));
      }
      const salesWorkflowMatch=path.match(/^\/api\/sales\/workflows\/([0-9a-f-]+)\/(revise|preview|approve|activate|restore)$/i);
      if(request.method==="POST"&&salesWorkflowMatch?.[1]&&salesWorkflowMatch[2]){
        if(salesWorkflowMatch[2]==="revise")return sendJson(response,201,await salesRoutes.reviseWorkflowDraft(salesWorkflowMatch[1],await readJson(request),workflowActor));
        return sendJson(response,200,await salesRoutes.workflowAction(salesWorkflowMatch[1],salesWorkflowMatch[2] as "preview"|"approve"|"activate"|"restore",await readJson(request),workflowActor));
      }
      // Sales playbook (1.1.0) for WhatsApp AI: same Owner mutation guard as the legacy workflow editor.
      if (request.method === "GET" && path === "/api/sales/playbooks") return sendJson(response,200,await salesPlaybooks.workspace());
      if (request.method === "POST" && path.startsWith("/api/sales/playbooks") && !workflowMutationAuthorized()) {
        return sendJson(response,403,{error:"Workspace owner approval is required."});
      }
      if (request.method === "POST" && path === "/api/sales/playbooks") {
        return sendJson(response,201,await salesPlaybooks.create(await readJson(request),workflowActor));
      }
      if (request.method === "POST" && path === "/api/sales/playbooks/deactivate") {
        return sendJson(response,200,await salesPlaybooks.deactivate(workflowActor));
      }
      const salesPlaybookMatch=path.match(/^\/api\/sales\/playbooks\/([0-9a-f-]+)\/(revise|preview|approve|activate|restore)$/i);
      if(request.method==="POST"&&salesPlaybookMatch?.[1]&&salesPlaybookMatch[2]){
        if(salesPlaybookMatch[2]==="revise")return sendJson(response,201,await salesPlaybooks.revise(salesPlaybookMatch[1],await readJson(request),workflowActor));
        return sendJson(response,200,await salesPlaybooks.action(salesPlaybookMatch[1],salesPlaybookMatch[2] as "preview"|"approve"|"activate"|"restore",await readJson(request),workflowActor));
      }
      const salesConversationMatch=path.match(/^\/api\/sales\/conversations\/([^/]+)(?:\/(takeover|return-to-ai))?$/);
      if(salesConversationMatch?.[1]){
        const conversationId=decodeURIComponent(salesConversationMatch[1]);
        if(request.method==="GET"&&!salesConversationMatch[2]){
          if(options.productionMode){const value=await ownerSales.conversation(conversationId);return value?sendJson(response,200,value):sendJson(response,404,{error:"Conversation not found."});}
          return sendJson(response,200,await salesRoutes.conversation(conversationId));
        }
        if(options.productionMode&&request.method==="POST")return sendJson(response,409,{code:"PRODUCTION_CHANNEL_NOT_CONNECTED",error:"Production Sales ownership mutations require a connected production channel."});
        if(request.method==="POST"&&salesConversationMatch[2]==="takeover")return sendJson(response,200,await salesRoutes.takeover(conversationId,await readJson(request)));
        if(request.method==="POST"&&salesConversationMatch[2]==="return-to-ai")return sendJson(response,200,await salesRoutes.returnToAi(conversationId,await readJson(request)));
      }
      if(await metaRoutes.handle(request,response,url))return;
      if(await openAIRoutes.handle(request,response,url))return;
      if(await assetRoutes.handle(request,response,url))return;
      if(await companyBrainEditorRoutes(request,response,url))return;
      if(await companyBrainRoutes.handle(request,response,url))return;
      if(path==="/api/missing-input-validation"){
        if(request.method==="GET")return sendJson(response,200,await capturedMissingInputView());
        if(request.method==="POST")return sendJson(response,200,await provideCapturedMissingInput(await readJson(request)));
      }
      const missingMatch=path.match(/^\/api\/tasks\/([0-9a-f-]+)\/missing-input(?:\/(authorize))?$/i);
      if(missingMatch?.[1]){
        const row=await database.query<{campaign_id:string}>("SELECT campaign_id FROM tasks WHERE id=$1",[missingMatch[1]]);
        if(!row.rows[0])return sendJson(response,404,{error:"Task not found"});
        await service.assertVisibleCampaign(row.rows[0].campaign_id);
        const inputs=new MissingInputService(database,[process.env.AI_PROVIDER_API_KEY,process.env.OPENAI_API_KEY].filter((s):s is string=>Boolean(s)));
        if(missingMatch[2]==="authorize"){
          if(request.method!=="POST")return sendJson(response,405,{error:"Method not allowed."});
          if(!workflowMutationAuthorized())return sendJson(response,403,{error:"Workspace owner confirmation is required."});
          const control=z.object({confirmed:z.literal(true),confirmationPhrase:z.string().optional()}).strict().parse(await readJson(request));
          return sendJson(response,200,await inputs.authorizeProviderResume(missingMatch[1],workflowActor,{confirmationPhrase:control.confirmationPhrase}));
        }
        if(request.method==="GET")return sendJson(response,200,await inputs.view(missingMatch[1]));
        if(request.method==="POST"){
          try{return sendJson(response,200,await inputs.provide(missingMatch[1],await readJson(request)));}
          catch(error){if(error instanceof ZodError)return sendJson(response,400,{error:"The submitted information is invalid.",code:"MISSING_INPUT_VALIDATION_FAILED",validation:missingInputValidationHints(error)});throw error;}
        }
      }
      if (request.method === "PUT" && path === "/api/settings") return sendJson(response,200,await service.saveSettings(await readJson(request,4_000_000),request.headers["x-nexrep-config-version"]));
      if (request.method === "GET" && path === "/api/system") { const system=await service.systemStatus();
        // Student cloud: WhatsApp lives in the private Vault, so the Settings card must not read environment variables.
        return sendJson(response,200,options.studentChannelSetup?{...system,whatsapp:await options.studentChannelSetup.dashboardSummary()}:system); }
      if (request.method === "GET" && path === "/api/system-health") return sendJson(response,200,await systemHealth(database,new Date(),true));
      if (request.method === "GET" && path === "/api/security/status") return sendJson(response,200,await service.securityStatus());
      if (request.method === "GET" && path === "/api/cleanup/preview") return sendJson(response,200,await service.cleanupPreview());
      if (request.method === "POST" && path === "/api/cleanup/classify") return sendJson(response,200,await service.classifyData(await readJson(request)));
      if (request.method === "POST" && path === "/api/cleanup/quarantine") return sendJson(response,200,await service.cleanupData(await readJson(request)));
      if (request.method === "POST" && path === "/api/cleanup/restore") return sendJson(response,200,await service.restoreData(await readJson(request)));
      if (request.method === "GET" && path === "/api/home") {
        const data=await service.home();data.approvals=await assets.enrichApprovals(data.approvals);return sendJson(response,200,data);
      }
      if (request.method === "GET" && path === "/api/usage") return sendJson(response,200,await service.providerUsage());
      if (request.method === "GET" && path === "/api/analytics") return sendJson(response,200,await service.analytics());
      if (request.method === "GET" && path === "/api/campaigns") return sendJson(response, 200, await service.campaigns());
      if (request.method === "POST" && path === "/api/campaigns") return sendJson(response, 201, await service.createCampaign(await readJson(request)));
      const campaignMatch = path.match(/^\/api\/campaigns\/([0-9a-f-]+)$/i);
      if (request.method === "GET" && campaignMatch?.[1]) {
        const c=await service.campaign(campaignMatch[1]);
        const ref=(c as any).metadata?.advertisingAssetSelection?.reference;
        return sendJson(response,200,{...c,advertisingAssets:ref?[await assets.detail(ref.asset_version_id)]:[]});
      }
      if (request.method === "GET" && path === "/api/tasks") return sendJson(response, 200, await service.tasks(url.searchParams.get("status") ?? undefined));
      const taskMatch=path.match(/^\/api\/tasks\/([0-9a-f-]+)(?:\/(run|retry))?$/i);
      if(taskMatch?.[1]){
        if(!assetRoutes.authorized(request))return sendJson(response,401,{error:'Protected task access required.'});
        if(request.method==='GET'&&!taskMatch[2]){
          const task=await service.task(taskMatch[1]);
          const retry=task.formalWorkflowRetry;
          return sendJson(response,200,{...task,
            formalWorkflowRetry:retry?(()=>{const csrf=formalRetryCsrf.issue(retry.binding);return {...retry,csrfToken:csrf.token,csrfExpiresInSeconds:csrf.expiresInSeconds};})():null,
            selectedAsset:task.selectedAssetReference?await assets.detail(task.selectedAssetReference.asset_version_id):null});
        }
        if(request.method==='POST'&&taskMatch[2]==='run'){
          try{return sendJson(response,200,await service.runTask(taskMatch[1],await readJson(request)));}
          catch(error){
            const diagnostic=formalWorkflowFailureDiagnostic(error);
            if(diagnostic)await safeExecutionTrace({
              requestId:traceRequestId,taskId:taskMatch[1],workflowState:'FORMAL_TASK_RUN_FAILED',
              error,httpStatus:409,failureStage:diagnostic.stage,failureCode:diagnostic.code,
              httpAttempted:diagnostic.httpAttempted,providerHttpStatus:diagnostic.providerHttpStatus,
              providerModel:diagnostic.providerModel,validationFieldPath:diagnostic.validationFieldPath,
            });
            throw error;
          }
        }
        if(request.method==='POST'&&taskMatch[2]==='retry'){
          if(!options.productionMode||!options.ownerAuthorized?.(request))return sendJson(response,403,{code:'FORMAL_TASK_RETRY_OWNER_AUTH_REQUIRED'});
          if(!exactSameOriginFormalRetry({origin:request.headers.origin,host:request.headers.host,secFetchSite:request.headers['sec-fetch-site']}))return sendJson(response,403,{code:'FORMAL_TASK_RETRY_ORIGIN_REJECTED'});
          const input=await readJson(request,8_192) as Record<string,unknown>;
          const token=typeof input.csrfToken==='string'?input.csrfToken:'';
          const header=request.headers['x-nexrep-csrf'];
          if(taskMatch[1]!==input.taskId||!formalRetryCsrf.consume(token,header,{
            taskId:input.taskId,campaignId:input.campaignId,workspaceId:input.workspaceId,
          })){
            return sendJson(response,403,{code:'FORMAL_TASK_RETRY_CSRF_REJECTED'});
          }
          const {csrfToken:_csrfToken,...retryInput}=input;
          return sendJson(response,200,await service.retryFormalWorkflowTask(retryInput,'production-workspace-owner'));
        }
      }
      if (request.method === "GET" && path === "/api/approvals") return sendJson(response, 200, await assets.enrichApprovals(await service.approvals()));
      const approvalMatch = path.match(/^\/api\/approvals\/([0-9a-f-]+)\/decision$/i);
      if (request.method === "POST" && approvalMatch?.[1]) {
        const type=await database.query<{subject_type:string}>('SELECT subject_type FROM approvals WHERE id=$1',[approvalMatch[1]]);
        if(type.rows[0]?.subject_type==='ASSET'){
          if(!assetRoutes.authorized(request))return sendJson(response,401,{error:'Protected asset access required.'});
          const input=await readJson(request) as {action:string;note?:string};
          try{return sendJson(response,200,await assets.decide(approvalMatch[1],input.action,String(input.note??'')));}catch(error){const detail=assetErrorDetail(error,'');return sendJson(response,400,{code:detail.code,error:assetErrorText(detail.code,'en'),messages:{zh:assetErrorText(detail.code,'zh'),en:assetErrorText(detail.code,'en')},...(options.productionMode?{}:{developerDetail:detail})});}
        }
        return sendJson(response, 200, await service.decideApproval(approvalMatch[1], await readJson(request)));
      }
      if (request.method === "GET" && path === "/api/company-brain") return sendJson(response, 200, await service.companyBrain());
      if (request.method === "GET" && path === "/api/ads-center") {
        const center = await service.adsCenter();
        const controlledWrite = studentMetaWriteRegistry ? await studentMetaWriteRegistry.controlledWriteState() : "NOT_CONFIGURED";
        return sendJson(response, 200, { ...center, metaExecution: { ...center.metaExecution, controlledWrite } });
      }
      const employeeMatch = path.match(/^\/api\/employees\/([a-z0-9-]+)$/);
      if (request.method === "GET" && employeeMatch?.[1]) return sendJson(response, 200, await service.employee(employeeMatch[1]));
      const conversationMatch = path.match(/^\/api\/conversations\/([0-9a-f-]+)$/i);
      if (request.method === "GET" && conversationMatch?.[1]) return sendJson(response, 200, await service.conversation(conversationMatch[1]));
      const conversationParticipantMatch = path.match(/^\/api\/conversations\/([0-9a-f-]+)\/participants$/i);
      if (request.method === "POST" && conversationParticipantMatch?.[1]) {
        if (!workflowMutationAuthorized()) return sendJson(response,403,{error:"Workspace owner confirmation is required."});
        return sendJson(response,200,await service.changeConversationParticipants(conversationParticipantMatch[1],await readJson(request)));
      }
      const conversationCloseMatch = path.match(/^\/api\/conversations\/([0-9a-f-]+)\/close$/i);
      if (request.method === "POST" && conversationCloseMatch?.[1]) {
        if (!workflowMutationAuthorized()) return sendJson(response,403,{error:"Workspace owner confirmation is required."});
        if (!strictUuid(conversationCloseMatch[1])) return sendJson(response,404,{error:"Not found"});
        return sendJson(response,200,await service.closeConversation(conversationCloseMatch[1]));
      }
      if(request.method==="GET"&&path==="/api/conversations/latest"){
        const type=url.searchParams.get("type")==="EMPLOYEE_WORKSPACE"?"EMPLOYEE_WORKSPACE":"AI_TEAM";
        const workspace=type==="EMPLOYEE_WORKSPACE"?url.searchParams.get("workspaceAgentId"):null;
        if(type==="EMPLOYEE_WORKSPACE"&&!workspace)return sendJson(response,400,{error:"workspaceAgentId is required."});
        return sendJson(response,200,await service.latestConversation(type,workspace));
      }
      const advisoryMatch=path.match(/^\/api\/advisory-sessions\/([^/]+)(\/retry)?$/i);
      if(advisoryMatch?.[1]&&strictUuid(advisoryMatch[1])){
        if(request.method==="GET"&&!advisoryMatch[2])return sendJson(response,200,await service.advisorySession(advisoryMatch[1]));
        if(request.method==="POST"&&advisoryMatch[2])return sendJson(response,202,await service.retryAdvisorySession(advisoryMatch[1],await readJson(request)));
      }
      if (request.method === "POST" && path === "/api/ask") {const result=await service.saveAskCommand(await readJson(request));if(result.decision.blockedReason){const failure=(result.decision.metadata as any)?.formalWorkflowFailure;await safeExecutionTrace({requestId:traceRequestId,employee:result.decision.resolvedAgent,taskId:result.decision.createdTaskId,workflowState:result.decision.workflowState,error:new Error(result.decision.blockedReason),httpStatus:201,failureStage:failure?.stage,failureCode:failure?.code,httpAttempted:failure?.httpAttempted,providerHttpStatus:failure?.providerHttpStatus,providerModel:failure?.providerModel});}return sendJson(response,201,result);}
      if(request.method==='GET'&&admission.kind==='STATIC'){
        response.writeHead(200,{"content-type":admission.asset.contentType});response.end(admission.asset.bytes);return;
      }
      if (request.method === "GET" && (path === "/" || !path.startsWith("/api/"))) {
        if(staticAssets.get(path))return sendJson(response,404,{error:'Static asset query is not allowed.'});
        if(!spaFallbackAllowed(path))return sendJson(response,404,{error:'Not found'});
        const html=staticAssets.get('/index.html');
        if(!html)throw new Error('STATIC_INDEX_MANIFEST_MISSING');
        response.writeHead(200,{"content-type":html.contentType});response.end(html.bytes);return;
      }
      sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      const cloudCode=error instanceof Error && ["CLOUD_CONFIGURATION_VERSION_UNSUPPORTED","CLOUD_CONFIGURATION_CONFLICT","CLOUD_UPGRADE_WRITES_FENCED"].includes(error.message)?error.message:null;
      if(cloudCode)return sendJson(response,cloudCode==="CLOUD_CONFIGURATION_VERSION_UNSUPPORTED"?406:cloudCode==="CLOUD_CONFIGURATION_CONFLICT"?409:503,{code:cloudCode});
      const status = error instanceof SalesCommandError ? error.status : error instanceof DashboardNotFoundError || error instanceof ArchivedValidationFixtureError ? 404 : error instanceof ZodError || error instanceof SyntaxError || error instanceof AiTeamInputError ? 400 : 409;
      const message = options.productionMode ? "Request could not be completed." : error instanceof ZodError ? "The submitted information is invalid." : error instanceof Error ? error.message : "Request failed.";
      const code=error instanceof SalesCommandError?error.code:error instanceof FormalWorkflowTaskRetryError?error.code:safeLocalDiscussionFailureCode(error);
      if(request.url==='/api/ask')await safeExecutionTrace({requestId:traceRequestId,error,httpStatus:status,workflowState:'REQUEST_FAILED'});
      // v2.3.3: a refused sales playbook save also names the field, line and reason (fixed values, never the typed text).
      const validation=error instanceof SalesPlaybookCommandError&&error.validation?error.validation:undefined;
      sendJson(response,status,{error:message,code,requestId:traceRequestId,...(validation?{validation}:{})});
    }
  };
  return createServer((request,response)=>{
    const admission=classifyCloudRequest(request,staticAssets);
    const gate=options.cloudConfiguration?.gate;
    if(!gate){void handle(request,response,admission);return;}
    const dispatch=async()=>{
      const finished=new Promise<void>(done=>{response.once('finish',done);response.once('close',done);});
      await handle(request,response,admission);await finished;
    };
    const operation=admission.kind==='STATIC'?dispatch():admission.kind==='READ_ONLY'?
      (gate.hasReadOnlyOperation?dispatch():gate.runReadOnly(admission.queryId,dispatch)):gate.run(dispatch);
    void operation.catch(()=>{if(!response.headersSent)sendJson(response,503,{code:'CLOUD_LICENSE_OR_UPGRADE_NOT_READY'});else response.destroy();});
  });
}

export async function startDashboardRuntime(control?:{onReady?:(runtime:{stop:()=>Promise<void>})=>void}) {
  await assertStudentUpdateAdmission(resolve(import.meta.dirname,'../..'));
  await assertStudentLicense();
  const studentUpdates=await configuredStudentUpdateCenter(resolve(import.meta.dirname,'../..'));
  const existingDatabase=existsSync(resolve(developmentDatabaseDirectory,'PG_VERSION'));
  const database = await openDevelopmentDatabase();
  try{if(existingDatabase)await verifyCloudStartupSchema(database,await readCloudReleaseMigrations(resolve(import.meta.dirname,'../../database/migrations')));else await applyDevelopmentMigrations(database);}catch(e){await database.close();throw e;}
  await applyPortableSeed(database);
  await new DeploymentConfigurationService(database).initializeCurrentDeployment();
  const openAIConnection = new OpenAIProviderConnectionService(database);
  await openAIConnection.hydrateRuntimeEnvironment();
  const port = Number(process.env.DASHBOARD_PORT ?? "3000");
  const whatsappInstallation=new StudentWhatsAppInstallation(database,{assertReady:assertCloudLicenseReady},process.env,undefined,{},async()=>{await assertStudentLicense();});
  await whatsappInstallation.initialize();
  const server = createDashboardServer(database, undefined, { whatsappInstallation,openAIProviderConnection: openAIConnection,...(studentUpdates?{studentUpdates}:{}) });
  const workerController = new AbortController();
  const worker = new OwnerStrategyRunWorker(
    database,
    new ConfiguredAdvisoryProviderFactory(process.env,database),
    { workerId: `dashboard-${process.pid}` },
  );
  await whatsappInstallation.start();
  const workerLoop = worker.start(workerController.signal);
  let stopping:Promise<void>|undefined;
  const stop = () => stopping ??= (async()=>{
    stopLicenseWatch();workerController.abort();
    // Stop accepting new HTTP work; drain in-flight handlers and the worker,
    // then stop WhatsApp/Outbox before physically closing PGlite.
    await new Promise<void>((resolve,reject)=>server.close(error=>error && (error as NodeJS.ErrnoException).code!=="ERR_SERVER_NOT_RUNNING"?reject(error):resolve()));
    await workerLoop;await whatsappInstallation.stop();await database.close();
  })();
  const stopLicenseWatch = watchStudentLicense(() => {void stop().then(()=>process.exit(0)).catch(()=>{process.exitCode=1;});});
  try{
    await initializeCapturedMissingInput();
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(port,"127.0.0.1",()=>{server.off('error',reject);console.log(`Dashboard ready at http://localhost:${port}`);resolve();});});
  }catch(error){
    // EADDRINUSE must not leave a background worker/PGlite open. Preserve the
    // first startup error if cleanup itself requires support.
    try{await stop();}catch{/* No false closed acknowledgement. */}throw error;
  }
  const signalStop=()=>{void stop().then(()=>process.exit(0)).catch(()=>{process.exitCode=1;});};
  process.on("SIGINT",signalStop);process.on("SIGTERM",signalStop);
  control?.onReady?.({stop});
  return {stop};
}
