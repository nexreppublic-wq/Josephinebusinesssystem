import {randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {ApplicationDatabase} from '../../database/database.js';
import {MetaRepository} from '../../integrations/meta-ads/repository.js';
import {MetaPerformanceService,dateRangeForPreset,type MetaEmployee} from '../../integrations/meta-ads/performance-service.js';
import {LiveMetaReadConnector} from '../../integrations/meta-ads/read-connector.js';
import {ScopedEnvironmentMetaSecretStore} from '../../integrations/meta-ads/credentials.js';
import {MarketingPerformanceAnalysisService} from '../../integrations/meta-ads/marketing-performance-analysis.js';
import {MetaBoundaryError} from '../../integrations/meta-ads/errors.js';
import {MetaPrepareSchema} from '../../schemas/meta/v1/meta.schema.js';
import {metaText} from './public/meta.js';
import {metaAuthorizationText} from './public/meta-authorization.js';
import {metaAuthorizationConfiguration} from '../../integrations/meta-ads/authorization-config.js';
import {MetaAuthorizationService} from '../../integrations/meta-ads/authorization-service.js';
import {MetaAuthorizationError,DisabledMetaAuthorizationPort,type MetaAuthorizationPort} from '../../integrations/meta-ads/authorization-contract.js';
import type {OwnerMetaAdsReadManager} from '../../integrations/meta-ads/owner-meta-ads-manager.js';
function secureReadConfiguration(environment:Readonly<Record<string,string|undefined>>){
 const accountId=environment.META_AD_ACCOUNT_ID?.trim().replace(/^act_/,'');
 const graphVersion=environment.META_GRAPH_API_VERSION?.trim();
 const currency=environment.META_EXPECTED_CURRENCY?.trim();
 const timezone=environment.META_EXPECTED_TIMEZONE?.trim();
 if(!environment.META_SYSTEM_USER_ACCESS_TOKEN?.trim()||!currency||!(/^[A-Z]{3}$/).test(currency)||!timezone)return null;
 try{new Intl.DateTimeFormat('en',{timeZone:timezone});}catch{return null;}
 const parsed=MetaPrepareSchema.safeParse({adAccountId:accountId,graphVersion,businessId:null});
 return parsed.success?parsed.data:null;
}
export function metaHttp(database:ApplicationDatabase,options:{environment?:Readonly<Record<string,string|undefined>>;fixturePort?:MetaAuthorizationPort;enableOfflineAuthorization?:boolean;ownerAuthorized?:(request:IncomingMessage)=>boolean;ownerMetaAdsManager?:OwnerMetaAdsReadManager|(()=>Promise<OwnerMetaAdsReadManager>)}={}){
 const repository=new MetaRepository(database),service=new MetaPerformanceService(repository),sessions=new Set<string>();
 const encryptedManager=()=>typeof options.ownerMetaAdsManager==='function'?options.ownerMetaAdsManager():Promise.resolve(options.ownerMetaAdsManager);
 const optionalOwnerVault=async()=>{
  try{const manager=await encryptedManager();return{manager,status:manager?await manager.status():null,unavailableCode:null as string|null};}
  catch(error){
   // A fresh student installation has a deployment workspace before its first
   // Company Brain is active. Settings is still readable in that state, while
   // every Meta mutation remains unavailable and fail-closed.
   if(error instanceof Error&&error.message==='OWNER_META_ADS_ACTIVE_BRAIN_REQUIRED')
    return{manager:undefined,status:null,unavailableCode:'ACTIVE_COMPANY_BRAIN_REQUIRED'};
   throw error;
  }
 };
 const environment=options.environment??process.env,configuration=metaAuthorizationConfiguration(environment);
 // Only MOCK can be armed here. No real authorization/discovery transport in this phase.
 const enabled=options.enableOfflineAuthorization===true&&options.fixturePort?.evidenceKind==='MOCK';
 const authorization=new MetaAuthorizationService(repository,configuration.config,options.fixturePort??new DisabledMetaAuthorizationPort(),enabled);
 const json=(r:ServerResponse,status:number,value:unknown)=>{r.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});r.end(JSON.stringify(value));};
 const local=(r:IncomingMessage)=>options.ownerAuthorized?options.ownerAuthorized(r):['localhost','127.0.0.1'].includes((r.headers.host??'').split(':')[0]!)&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(r.socket.remoteAddress??'')&&r.headers['sec-fetch-site']!=='cross-site';
 const sessionOf=(r:IncomingMessage)=>r.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('meta_session='))?.slice('meta_session='.length);
 const authorized=(r:IncomingMessage)=>local(r)&&sessions.has(sessionOf(r)??'');
 const body=async(r:IncomingMessage)=>{let s='';for await(const c of r){s+=String(c);if(s.length>2000)throw new MetaBoundaryError('INVALID_INPUT');}return JSON.parse(s||'{}') as unknown;};
 return {async handle(req:IncomingMessage,res:ServerResponse,url:URL){if(!url.pathname.startsWith('/api/meta/'))return false;
  try{
   if(url.pathname==='/api/meta/oauth/callback'&&req.method==='GET'){
    if(options.ownerMetaAdsManager)throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');
    // OAuth top-level return may be cross-site; exact callback host, session and
    // one-use state are required. Callback query never echoed/logged or rendered.
    let result='STATE_INVALID';
    try{const session=sessionOf(req);const expected=configuration.config?new URL(configuration.config.redirectUri):null;
     if(!session||!sessions.has(session)||!expected||expected.host!==req.headers.host||!local(req))throw new MetaAuthorizationError('STATE_INVALID');
     const workspaceId=await repository.deploymentWorkspaceId();await authorization.callback(workspaceId,session,{state:url.searchParams.get('state')??'',code:url.searchParams.get('code')??'',denied:url.searchParams.get('error')==='access_denied',providerError:url.searchParams.has('error')&&url.searchParams.get('error')!=='access_denied'});result='SELECT_ACCOUNT';
    }catch(e){result=e instanceof MetaAuthorizationError?e.code:'AUTH_PROVIDER_ERROR';}
    res.writeHead(303,{'location':`/#/settings#meta-auth=${result}`,'cache-control':'no-store','referrer-policy':'no-referrer'});res.end();return true;
   }
   if(url.pathname==='/api/meta/session'&&req.method==='GET'){if(!local(req)){json(res,403,{messages:{zh:metaText('permission','zh'),en:metaText('permission','en')}});return true;}const existing=sessionOf(req),session=existing&&sessions.has(existing)?existing:randomUUID();sessions.add(session);res.setHeader('set-cookie',`meta_session=${session}; HttpOnly; ${options.ownerAuthorized?'Secure; ':''}SameSite=Lax; Path=/`);json(res,200,{access:options.ownerAuthorized?'PRODUCTION_OWNER':'LOCAL_WORKSPACE_OWNER',productionOwnerAuthentication:options.ownerAuthorized?'ENABLED':'NOT_IMPLEMENTED'});return true;}
   if(!authorized(req)){json(res,403,{messages:{zh:metaText('permission','zh'),en:metaText('permission','en')}});return true;}
   const workspaceId=await repository.deploymentWorkspaceId();
   if(url.pathname==='/api/meta/connection'&&req.method==='GET'){
    const c=await repository.connection(workspaceId);
    const choices=await authorization.choices(workspaceId,sessionOf(req)!);
    const lifecycle=await authorization.lifecycle(workspaceId);
    // Explicit projection: credential/token references, scopes/raw errors never sent.
    const current=await repository.connection(workspaceId);
    const failedStatus=choices.status==='ERROR'?'ERROR':choices.status==='EXPIRED'?'NEEDS_RECONNECT':choices.status==='PERMISSION_LIMITED'?'PERMISSION_LIMITED':'NOT_CONNECTED';
    const certified=current?Boolean((await repository.snapshots(workspaceId,current.connectionId)).length):false;
    const ownerState=await optionalOwnerVault(),vaultManager=ownerState.manager,ownerVault=ownerState.status;
    const secureConfig=options.ownerMetaAdsManager?ownerVault?.publicIdentifiers:secureReadConfiguration(environment);
    json(res,200,{status:['CONNECTING','SELECT_ACCOUNT'].includes(choices.status)?'CONNECTING':current?.status??failedStatus,businessId:c?.businessId??null,adAccountId:c?.adAccountId??null,readCapability:current?.readCapability??false,writeCapability:false,lastVerifiedAt:c?.lastVerifiedAt??null,lastSyncAt:c?.lastSyncAt??null,setupPrepared:Boolean(c)||['CONNECTING','SELECT_ACCOUNT'].includes(choices.status),oauthReady:options.ownerMetaAdsManager?false:enabled&&configuration.valid,systemUserVaultReady:Boolean(ownerVault?.configured),metaAdsVaultState:ownerVault?.state??null,setupUnavailableCode:ownerState.unavailableCode,realReadCertified:certified,authorizationStage:choices.status,configurationReady:options.ownerMetaAdsManager?Boolean(ownerVault?.configured):configuration.valid,missingConfiguration:options.ownerMetaAdsManager?(ownerVault?.configured?[]:[ownerState.unavailableCode??'OWNER_META_ADS_PRIVATE_VAULT']):configuration.missing,accountName:lifecycle?.accountName??null,businessName:lifecycle?.businessName??null,expiresAt:lifecycle?.expiresAt??null,lifecycle:lifecycle?.lifecycle??null,secureReadSetupAvailable:options.ownerMetaAdsManager?ownerState.unavailableCode===null:Boolean(secureConfig),secureReadPrepared:Boolean(current?.credentialReference),secureReadAccountSuffix:secureConfig?.adAccountId.slice(-4)??null});return true;
   }
   if(url.pathname==='/api/meta/connection/prepare-secure-read'&&req.method==='POST'){
    if(options.ownerMetaAdsManager)throw new MetaBoundaryError('INVALID_INPUT');
    const input=await body(req);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)throw new MetaBoundaryError('INVALID_INPUT');
    const secureConfig=secureReadConfiguration(environment);if(!secureConfig)throw new MetaBoundaryError('INVALID_INPUT');
    const c=await repository.prepareSecureEnvironmentRead(workspaceId,secureConfig);
    json(res,200,{prepared:Boolean(c?.credentialReference),connected:c?.status==='CONNECTED',readOnly:true});return true;
   }
   if(url.pathname==='/api/meta/connection'&&req.method==='POST'){if(options.ownerMetaAdsManager)throw new MetaBoundaryError('INVALID_INPUT');await repository.prepare(workspaceId,await body(req));json(res,201,{prepared:true,connected:false});return true;}
   if(url.pathname==='/api/meta/disconnect'&&req.method==='POST'){const vaultManager=await encryptedManager();if(vaultManager)await vaultManager.disable();else await authorization.disconnect(workspaceId);json(res,200,{disconnected:true});return true;}
   if(url.pathname==='/api/meta/oauth/start'&&req.method==='POST'){if(options.ownerMetaAdsManager)throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');const v=await body(req) as {consent:unknown};json(res,200,await authorization.begin(workspaceId,sessionOf(req)!,v.consent));return true;}
   if(url.pathname==='/api/meta/oauth/accounts'&&req.method==='GET'){if(options.ownerMetaAdsManager)throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');json(res,200,await authorization.choices(workspaceId,sessionOf(req)!));return true;}
   if(url.pathname==='/api/meta/oauth/select'&&req.method==='POST'){if(options.ownerMetaAdsManager)throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');json(res,200,await authorization.select(workspaceId,sessionOf(req)!,await body(req)));return true;}
   const match=url.pathname.match(/^\/api\/meta\/performance\/(marketing-manager|ads-specialist)$/);
   if(match?.[1]&&req.method==='GET'){
    await authorization.lifecycle(workspaceId);
    const c=await repository.connection(workspaceId),snapshots=c?await repository.snapshots(workspaceId,c.connectionId):[];
    const vaultManager=await encryptedManager();
    const ownerVault=vaultManager?await vaultManager.status():null;
    const secureConfig=options.ownerMetaAdsManager?ownerVault?.publicIdentifiers:secureReadConfiguration(environment);
    // Owner Cloud keeps the expected timezone/currency inside the encrypted
    // Owner vault, not in Railway variables. Before the first real snapshot
    // exists, the public identifiers are the only safe source for the preset
    // range and must not expose either secret field.
    const timezone=snapshots[0]?.accountTimezone??(options.ownerMetaAdsManager
      ?ownerVault?.publicIdentifiers?.expectedTimezone:environment.META_EXPECTED_TIMEZONE);
    const expectedCurrency=options.ownerMetaAdsManager
      ?ownerVault?.publicIdentifiers?.expectedCurrency:environment.META_EXPECTED_CURRENCY;
    const presetRaw=url.searchParams.get('preset');if(presetRaw&&!['7','14','30'].includes(presetRaw))throw new MetaBoundaryError('INVALID_INPUT');
    const requestedPreset=presetRaw?Number(presetRaw) as 7|14|30:null;
    const range=requestedPreset&&timezone?dateRangeForPreset(requestedPreset,timezone):url.searchParams.has('since')||url.searchParams.has('until')?{since:url.searchParams.get('since'),until:url.searchParams.get('until')}:undefined;
    const result=await service.view(workspaceId,match[1] as MetaEmployee,range);
    json(res,200,{...result,accountTimezone:result.accountTimezone??timezone??null,expectedCurrency:expectedCurrency??null,
     requestedPreset,requestedDateRange:range??null,refreshReady:Boolean(c?.credentialReference&&(options.ownerMetaAdsManager?ownerVault?.state==='READ_ONLY':environment.META_SYSTEM_USER_ACCESS_TOKEN?.trim())&&timezone),secureReadSetupAvailable:options.ownerMetaAdsManager?true:Boolean(secureConfig),secureReadPrepared:Boolean(c?.credentialReference),secureReadAccountSuffix:secureConfig?.adAccountId.slice(-4)??null});return true;
   }
   if(url.pathname==='/api/meta/refresh'&&req.method==='POST'){
    const v=await body(req) as {employee:MetaEmployee;preset?:7|14|30;dateRange?:unknown};if(v.dateRange&&v.preset===undefined)await service.manualRefresh(workspaceId,v.employee,v.dateRange);if(!v.preset||![7,14,30].includes(v.preset))throw new MetaBoundaryError('INVALID_INPUT');const c=await repository.connection(workspaceId);if(!c?.credentialReference)throw new MetaBoundaryError('NOT_CONNECTED');
    const snapshots=await repository.snapshots(workspaceId,c.connectionId);
    let port:LiveMetaReadConnector,expected:{currency?:string;timezone?:string},timeZone:string|undefined;
    if(options.ownerMetaAdsManager){const vaultManager=await encryptedManager();if(!vaultManager)throw new MetaBoundaryError('NOT_CONNECTED');const vault=await vaultManager.readConfiguration();if(vault.state!=='READ_ONLY'||vault.connectionId!==c.connectionId||vault.referenceId!==c.credentialReference)throw new MetaBoundaryError('NOT_CONNECTED');port=new LiveMetaReadConnector(vaultManager.vault);expected={currency:vault.expectedCurrency,timezone:vault.expectedTimezone};timeZone=snapshots[0]?.accountTimezone??vault.expectedTimezone;}
    else{const bindings=new Map([[c.credentialReference,{workspaceId,connectionId:c.connectionId,environmentName:'META_SYSTEM_USER_ACCESS_TOKEN'}]]);port=new LiveMetaReadConnector(new ScopedEnvironmentMetaSecretStore(bindings,environment));expected={...(environment.META_EXPECTED_CURRENCY?{currency:environment.META_EXPECTED_CURRENCY}:{}),...(environment.META_EXPECTED_TIMEZONE?{timezone:environment.META_EXPECTED_TIMEZONE}:{})};timeZone=snapshots[0]?.accountTimezone??environment.META_EXPECTED_TIMEZONE;}
    if(!timeZone)throw new MetaBoundaryError('INVALID_INPUT');
    const result=await service.refreshReal(workspaceId,c.connectionId,v.employee,dateRangeForPreset(v.preset,timeZone),port,undefined,expected);json(res,200,{snapshotId:result.snapshot.snapshotId,dateRange:result.snapshot.dateRange});return true;
   }
   if(url.pathname==='/api/meta/analysis/marketing'&&req.method==='POST'){const v=await body(req) as {snapshotId:string};json(res,201,await new MarketingPerformanceAnalysisService(database,repository,environment).analyze(workspaceId,v.snapshotId));return true;}
   throw new MetaBoundaryError('INVALID_INPUT');
  }catch(error){const code=error instanceof MetaAuthorizationError?error.code:error instanceof MetaBoundaryError?error.code:'INVALID_INPUT';const translate=error instanceof MetaAuthorizationError?metaAuthorizationText:metaText;json(res,400,{code,messages:{zh:translate(code,'zh'),en:translate(code,'en')}});return true;}
 }};
}
