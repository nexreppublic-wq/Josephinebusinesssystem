import {inspect} from 'node:util';
import {MetaBoundaryError} from './errors.js';
export interface MetaCredentialScope {workspaceId:string;connectionId:string;referenceId:string;credentialRevision?:string}
export interface MetaSecretStore {withToken<T>(scope:MetaCredentialScope,use:(token:string)=>Promise<T>):Promise<T>}
/** Bindings are supplied by a trusted deployment owner, never HTTP business input.
 * No legacy variable fallback, no .env import, no DB token, no token in serialization. */
export class ScopedEnvironmentMetaSecretStore implements MetaSecretStore {
 #bindings:ReadonlyMap<string,{workspaceId:string;connectionId:string;environmentName:string}>;
 #environment:Readonly<Record<string,string|undefined>>;
 constructor(bindings:ReadonlyMap<string,{workspaceId:string;connectionId:string;environmentName:string}>,environment:Readonly<Record<string,string|undefined>>){this.#bindings=new Map([...bindings].map(([id,b])=>[id,{...b}]));this.#environment=environment;}
 async withToken<T>(scope:MetaCredentialScope,use:(token:string)=>Promise<T>):Promise<T>{
  const b=this.#bindings.get(scope.referenceId);
  if(!b||b.workspaceId!==scope.workspaceId||b.connectionId!==scope.connectionId)throw new MetaBoundaryError('NOT_CONNECTED');
  const token=this.#environment[b.environmentName];if(!token?.trim())throw new MetaBoundaryError('EXPIRED');
  return use(token);
 }
 toJSON(){return {boundary:'SCOPED_SECRET_STORE'};}
 [inspect.custom](){return this.toJSON();}
}
