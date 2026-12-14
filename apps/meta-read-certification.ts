import {randomUUID} from 'node:crypto';
import {openDevelopmentDatabase} from '../database/dev/context.js';
import {MetaRepository} from '../integrations/meta-ads/repository.js';
import {ScopedEnvironmentMetaSecretStore} from '../integrations/meta-ads/credentials.js';
import {LiveMetaReadConnector} from '../integrations/meta-ads/read-connector.js';
import {MetaPerformanceService,dateRangeForPreset} from '../integrations/meta-ads/performance-service.js';
import {MetaBoundaryError} from '../integrations/meta-ads/errors.js';

const required=(name:string)=>{const value=process.env[name]?.trim();if(!value)throw new Error(`Missing secure configuration: ${name}`);return value;};
const database=await openDevelopmentDatabase();
try{
 const repository=new MetaRepository(database),workspaceId=await repository.deploymentWorkspaceId();
 const adAccountId=required('META_AD_ACCOUNT_ID').replace(/^act_/,'');const graphVersion=required('META_GRAPH_API_VERSION'),currency=required('META_EXPECTED_CURRENCY'),timezone=required('META_EXPECTED_TIMEZONE');required('META_SYSTEM_USER_ACCESS_TOKEN');
 let connection=await repository.connection(workspaceId);
 if(!connection)connection=await repository.prepare(workspaceId,{adAccountId,businessId:null,graphVersion});
 if(!connection||connection.adAccountId!==adAccountId||connection.graphVersion!==graphVersion)throw new MetaBoundaryError('ACCOUNT_INACCESSIBLE');
 let referenceId=connection.credentialReference;if(!referenceId){referenceId=randomUUID();await repository.registerCredentialReference({workspaceId,connectionId:connection.connectionId,referenceId},'SECURE_ENV');connection=await repository.connection(workspaceId);}
 if(!connection?.credentialReference)throw new MetaBoundaryError('NOT_CONNECTED');
 const bindings=new Map([[connection.credentialReference,{workspaceId,connectionId:connection.connectionId,environmentName:'META_SYSTEM_USER_ACCESS_TOKEN'}]]),port=new LiveMetaReadConnector(new ScopedEnvironmentMetaSecretStore(bindings,process.env));
 const result=await new MetaPerformanceService(repository).refreshReal(workspaceId,connection.connectionId,'marketing-manager',dateRangeForPreset(7,timezone),port,undefined,{currency,timezone});
 const entities=result.snapshot.entities,metricRows=entities.filter(e=>Object.values(e.metrics).some(m=>m.provenance==='META_RAW')).length;
 process.stdout.write(`${JSON.stringify({status:'VERIFIED_REAL_READ',accountResolved:`act_***${adAccountId.slice(-4)}`,currency:entities[0]?.currency??null,timezone:result.snapshot.accountTimezone,dateRange:result.snapshot.dateRange,campaignCount:entities.filter(e=>e.level==='campaign').length,adSetCount:entities.filter(e=>e.level==='adset').length,adCount:entities.filter(e=>e.level==='ad').length,insightsCount:metricRows,paging:result.stats,snapshotId:result.snapshot.snapshotId,writeOperations:0},null,2)}\n`);
}catch(error){const code=error instanceof MetaBoundaryError?error.code:'CERTIFICATION_FAILED';process.stderr.write(`${JSON.stringify({status:'FAILED',code})}\n`);process.exitCode=1;}finally{await database.close();}
