export interface RuntimeOperationScope {readonly closed:boolean;run<T>(work:()=>Promise<T>):Promise<T>}
let providerScope:RuntimeOperationScope|undefined;
/** One explicitly bound Cloud workspace per process. Closed binding persists;
 * never silently fall back to an unleased Desktop Provider. */
export function installProviderOperationScope(scope:RuntimeOperationScope){
  if(providerScope&&!providerScope.closed)throw new Error('CLOUD_PROVIDER_SCOPE_ALREADY_BOUND');providerScope=scope;
}
export function runProviderOperation<T>(work:()=>Promise<T>):Promise<T>{return providerScope?providerScope.run(work):work();}
