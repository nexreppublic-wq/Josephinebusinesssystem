export interface CachedReadinessProbeOptions {
  check:()=>Promise<void>;
  timeoutMs?:number;
  cacheMs?:number;
  negativeCacheMs?:number;
  now?:()=>number;
}

/** A bounded readiness view over one shared underlying probe.  Timing out a
 * caller never releases the single-flight slot: the database check must
 * actually settle before another one can begin.  Short negative caching keeps
 * a failed dependency from being hammered by health-check concurrency. */
export function createCachedReadinessProbe(options:CachedReadinessProbeOptions){
  const timeoutMs=options.timeoutMs??750,cacheMs=options.cacheMs??1000,negativeCacheMs=options.negativeCacheMs??250,now=options.now??Date.now;
  let readyUntil=0,failedUntil=0,lastFailure:unknown,pending:Promise<void>|undefined;
  return async()=>{
    if(now()<readyUntil)return;
    if(now()<failedUntil)throw lastFailure;
    if(!pending){
      lastFailure=undefined;
      const operation=Promise.resolve().then(options.check);
      pending=operation.then(
        ()=>{readyUntil=now()+cacheMs;},
        error=>{lastFailure=error;failedUntil=now()+negativeCacheMs;},
      ).finally(()=>{pending=undefined;});
    }
    const current=pending;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([current,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('CLOUD_READINESS_TIMEOUT')),timeoutMs);timer.unref?.();})]);
      if(lastFailure!==undefined)throw lastFailure;
    }finally{if(timer)clearTimeout(timer);}
  };
}

