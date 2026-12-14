import {lstat} from 'node:fs/promises';import {resolve,join,dirname} from 'node:path';
import type {ApplicationDatabase} from '../../database/database.js';
import {OpenAIProviderConnectionService,type OpenAIProviderConnectionOptions} from '../provider-connection/openai-provider-connection.service.js';
import {CloudResourceScope} from './cloud-resource-scope.js';
import type {CloudWriterRegistry} from './cloud-writer-registry.js';
export async function registerCloudProviderVault(input:{database:ApplicationDatabase;registry:CloudWriterRegistry;directory:string;options:OpenAIProviderConnectionOptions}){
  const directory=resolve(input.directory),environment=input.options.environment;
  if(!environment)throw new Error('CLOUD_VAULT_EXPLICIT_ENVIRONMENT_REQUIRED');
  const keyPath=join(directory,'openai-provider-vault.key');
  const validate=async()=>{for(let p=directory;;){const s=await lstat(p);if(s.isSymbolicLink()||!s.isDirectory())throw new Error('CLOUD_VAULT_UNSAFE_PATH');const parent=dirname(p);if(parent===p)break;p=parent;}try{const stat=await lstat(keyPath);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw new Error('CLOUD_VAULT_UNSAFE_KEY_FILE');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}};
  await validate();
  if(input.options.vaultKeyPath&&resolve(input.options.vaultKeyPath)!==keyPath||environment.OPENAI_CREDENTIAL_VAULT_KEY_PATH&&resolve(environment.OPENAI_CREDENTIAL_VAULT_KEY_PATH)!==keyPath)throw new Error('CLOUD_VAULT_PATH_BINDING_REQUIRED');
  let service:OpenAIProviderConnectionService|undefined;
  const scope=new CloudResourceScope(input.registry,'provider-vault',async()=>{delete environment.AI_PROVIDER_API_KEY;delete environment.OPENAI_API_KEY;},validate);
  await input.registry.register('provider-vault',async()=>{
    service=new OpenAIProviderConnectionService(input.database,{...input.options,vaultKeyPath:keyPath,operationScope:scope});return scope;
  });
  return {service:service!,scope};
}
