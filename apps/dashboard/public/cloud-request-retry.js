export const CLOUD_STARTUP_RETRY_DELAYS_MS=Object.freeze([500,1000]);
export const CLOUD_STARTUP_RETRY_PATHS=Object.freeze(['/api/config']);
const startupPaths=new Set(CLOUD_STARTUP_RETRY_PATHS);
const activeStartupRequests=new Map();

function retryAfterMs(response,now=Date.now){
  const raw=response.headers?.get?.('retry-after');
  if(!raw)return 0;
  if(/^\d+(?:\.\d+)?$/.test(raw))return Math.min(5000,Math.max(0,Number(raw)*1000));
  const at=Date.parse(raw);return Number.isFinite(at)?Math.min(5000,Math.max(0,at-now())):0;
}

async function requestWithStartupRetry(fetcher,path,options,sleep,random){
  let retry=0;
  for(;;){
    const response=await fetcher(path,options);
    const data=await response.json();
    const startupUnavailable=response.status===503&&data?.code==='CLOUD_LICENSE_OR_UPGRADE_NOT_READY';
    if(response.ok||!startupUnavailable||retry>=CLOUD_STARTUP_RETRY_DELAYS_MS.length)return{response,data,retries:retry};
    const base=Math.max(CLOUD_STARTUP_RETRY_DELAYS_MS[retry],retryAfterMs(response));
    const jitter=Math.floor(base*0.2*Math.max(0,Math.min(1,random())));
    retry++;await sleep(base+jitter);
  }
}

export async function fetchDashboardJson(fetcher,path,options={},sleep=ms=>new Promise(done=>setTimeout(done,ms)),random=Math.random){
  const method=String(options.method??'GET').toUpperCase();
  const eligible=method==='GET'&&!options.signal&&startupPaths.has(path);
  if(!eligible){const response=await fetcher(path,options);return{response,data:await response.json(),retries:0};}
  const existing=activeStartupRequests.get(path);if(existing)return existing;
  const pending=requestWithStartupRetry(fetcher,path,options,sleep,random).finally(()=>{if(activeStartupRequests.get(path)===pending)activeStartupRequests.delete(path);});
  activeStartupRequests.set(path,pending);return pending;
}
