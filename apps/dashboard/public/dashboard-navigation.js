/** Session-memory presentation only. Never authorizes a write or caches API facts. */
export function createReadOnlyPageCache({limit=6,maxBytes=1500000}={}){
  const pages=new Map();let bytes=0;
  return {get(key){return pages.get(key)??null;},put(key,html){if(typeof html!=='string'||html.length>maxBytes)return;const old=pages.get(key);if(old)bytes-=old.length;pages.delete(key);pages.set(key,html);bytes+=html.length;while(pages.size>limit||bytes>maxBytes){const first=pages.keys().next().value;bytes-=pages.get(first).length;pages.delete(first);}},clear(){pages.clear();bytes=0;}};
}
/** Coalesce concurrent GETs only; successful data is never retained here. */
export function createPendingReads(){
  const pending=new Map();let epoch=0;
  return {run(key,work){const hit=pending.get(key);if(hit)return hit;const generation=epoch;const p=Promise.resolve().then(work).finally(()=>{if(generation===epoch&&pending.get(key)===p)pending.delete(key);});pending.set(key,p);return p;},clear(){epoch++;pending.clear();}};
}
