import type {MetaEntitySchema,MetaPerformanceSnapshot,Metric} from '../../schemas/meta/v1/meta.schema.js';
import type {z} from 'zod';

type Entity=z.infer<typeof MetaEntitySchema>;
export type ReviewCategory='SCALE_CANDIDATE'|'OBSERVE'|'OPTIMIZE'|'REDUCE_CANDIDATE'|'PAUSE_CANDIDATE';
export type PerformanceReview={
 label:'DETERMINISTIC_PERFORMANCE_REVIEW';overallStatus:'STRONG'|'STABLE'|'NEEDS_ATTENTION'|'INSUFFICIENT_DATA';
 working:string[];attention:string[];recommendations:Array<{entityId:string;entityName:string|null;category:ReviewCategory;reason:string;peerGroup:string|null}>;
 peerGroups:Array<{key:string;objective:string;resultType:string;entityIds:string[]}>;
};

function value(metric:Metric){return metric.value;}
function primaryResult(entity:Entity){
 const eligible=entity.actions.filter(a=>a.count.value!==null).sort((a,b)=>(b.count.value??-1)-(a.count.value??-1)||a.actionType.localeCompare(b.actionType));
 return eligible[0]??null;
}
function mean(values:number[]){return values.reduce((a,b)=>a+b,0)/values.length;}
function active(entity:Entity){return ['ACTIVE','1'].includes(entity.effectiveStatus??entity.status??'');}

export function buildPerformanceReview(snapshot:MetaPerformanceSnapshot):PerformanceReview{
 const campaigns=snapshot.entities.filter(e=>e.level==='campaign');
 const grouped=new Map<string,Entity[]>();
 for(const campaign of campaigns){const result=primaryResult(campaign);if(!campaign.objective||!result)continue;const key=`${campaign.objective}|${result.actionType}`;const rows=grouped.get(key)??[];rows.push(campaign);grouped.set(key,rows);}
 const peerGroups=[...grouped.entries()].filter(([,rows])=>rows.length>=2).map(([key,rows])=>({key,objective:rows[0]!.objective!,resultType:primaryResult(rows[0]!)!.actionType,entityIds:rows.map(r=>r.id)}));
 const recommendations:PerformanceReview['recommendations']=[];
 const reviewable=campaigns.filter(c=>active(c)||c.metrics.spend.value!==null||c.metrics.impressions.value!==null||c.metrics.clicks.value!==null||c.actions.some(a=>a.count.value!==null));
 for(const campaign of reviewable){
  const result=primaryResult(campaign),groupKey=campaign.objective&&result?`${campaign.objective}|${result.actionType}`:null,peers=groupKey?grouped.get(groupKey)??[]:[];
  let category:ReviewCategory='OBSERVE',reason='No semantically valid peer group is available; continue observing without cross-objective comparison.';
  if(!active(campaign)){category='OBSERVE';reason='The selected period contains performance evidence, but current delivery is not active. Preserve the historical signal without recommending an already-applied pause.';}
  else if(peers.length>=2){
   const peerCtr=peers.map(p=>value(p.metrics.ctr)).filter((v):v is number=>v!==null),peerCpc=peers.map(p=>value(p.metrics.cpc)).filter((v):v is number=>v!==null),peerCpr=peers.map(p=>primaryResult(p)?.costPerResult.value??null).filter((v):v is number=>v!==null);
   const ctr=value(campaign.metrics.ctr),cpc=value(campaign.metrics.cpc),cpr=result?.costPerResult.value??null;
   const goodCtr=ctr!==null&&peerCtr.length===peers.length&&ctr>=mean(peerCtr),goodCpc=cpc!==null&&peerCpc.length===peers.length&&cpc<=mean(peerCpc),goodCpr=cpr!==null&&peerCpr.length===peers.length&&cpr<=mean(peerCpr);
   const known=[peerCtr.length===peers.length,peerCpc.length===peers.length,peerCpr.length===peers.length].filter(Boolean).length;
   const good=[goodCtr,goodCpc,goodCpr].filter(Boolean).length;
   if(known>=2&&good===known){category='SCALE_CANDIDATE';reason='CTR and available cost metrics compare favorably within the same objective/result peer group.';}
   else if(known>=2&&good===0){category='REDUCE_CANDIDATE';reason='Available engagement and cost metrics trail the same objective/result peer group. Human review is required.';}
   else if(known>=1){category='OPTIMIZE';reason='Performance is mixed within the same objective/result peer group; review creative, delivery and cost signals.';}
  }
  recommendations.push({entityId:campaign.id,entityName:campaign.name,category,reason,peerGroup:peers.length>=2?groupKey:null});
 }
 const account=snapshot.entities.find(e=>e.level==='account');
 const working:string[]=[];const attention:string[]=[];
 if(account?.metrics.spend.value!==null)working.push('Meta spend is available from the account-level insight row.');
 if(campaigns.some(c=>c.metrics.ctr.value!==null))working.push('Campaign engagement metrics are available for review.');
 if(!campaigns.length)attention.push('No campaigns were returned for the selected period.');
 if(campaigns.some(c=>!c.objective))attention.push('Some campaigns have no objective context, so peer comparison is withheld.');
 if(!peerGroups.length&&campaigns.length>1)attention.push('No campaigns share a valid objective/result peer group; cross-campaign ranking is withheld.');
 attention.push('Leads and CPL remain unavailable until a Meta action is explicitly verified as a Lead.');
 const scalable=recommendations.filter(r=>r.category==='SCALE_CANDIDATE').length,needsAttention=recommendations.filter(r=>['REDUCE_CANDIDATE','PAUSE_CANDIDATE'].includes(r.category)).length;
 const overallStatus=campaigns.length===0?'INSUFFICIENT_DATA':needsAttention>0?'NEEDS_ATTENTION':scalable>0?'STRONG':'STABLE';
 return {label:'DETERMINISTIC_PERFORMANCE_REVIEW',overallStatus,working,attention,recommendations,peerGroups};
}
