import {escapeHtml as esc} from './approval-renderers/shared.js';
import {advertisingCreativeMarkup} from './ads-assets.js';
import {outputDisplayName} from './output-display.js';
const labels={open:['打开任务','Open Task'],run:['运行','Run'],campaign:['营销活动','Campaign'],status:['状态','Status'],created:['创建时间','Created Time'],updated:['更新时间','Updated Time'],priority:['优先级','Priority'],blocked:['当前任务已阻塞','This task is blocked'],waiting:['等待上游任务及审批完成','Waiting for upstream task and approval'],missing:['等待你补充资料','Waiting for your input'],resolved:['资料已完整保存，等待Owner授权','All requested information is saved; waiting for Owner authorization'],timeoutResolved:['超时恢复条件已核验，等待Business Owner授权','Timeout recovery conditions are verified; waiting for Business Owner authorization'],authorize:['授权重新运行','Authorize Resume'],authorizeConfirm:['确认授权当前任务使用已保存资料重新运行一次？授权本身不会调用AI；随后仍须另按「运行 AI 广告投手」。','Authorize this Task to resume once with the saved answers? Authorization itself does not call AI; Run AI Ads Specialist remains a separate click.'],timeoutAuthorize:['授权一次新的广告调用','Authorize One New Ads Call'],timeoutConfirm:['上一笔广告调用已发出HTTP但超时，费用状态为UNKNOWN。是否仅授权一次新的调用？授权本身不会调用AI，也不会自动回放。','The previous Ads call attempted HTTP but timed out and its cost is UNKNOWN. Authorize exactly one new call? Authorization itself does not call AI or replay automatically.'],authorized:['授权已记录；尚未调用AI。','Authorization recorded; AI has not been called.'],unknown:['当前工作流阶段尚未就绪','The current workflow stage is not ready'],upstreamConflict:['已保存资料与已批准上游资料存在确定性冲突','Saved answers conflict with approved upstream facts'],review:['查看审批','Review Approval'],notice:['只有明确点击运行才会调用 AI；最多一次Provider调用，输出仍需人工审批。','Only an explicit Run click calls AI; at most one Provider call is allowed and output still requires Human Approval.'],running:['正在运行，请勿重复提交。','Running; do not submit again.'],failed:['运行未完成；请查看上方固定错误码。','Run did not complete; check the fixed diagnostic above.'],retryNotice:['这只会重试当前阻塞任务一次，不会新建营销活动或任务；结果仍停在人工审批，不会执行外部动作。','This retries this blocked Task once. It creates no Campaign or Task; the result still stops for Human Approval and performs no external action.'],retry:['重试此任务','Retry this Task'],retryConfirm:['确认只重试此任务一次？本次可能调用一次 AI，输出仍需人工审批。','Retry only this Task once? This may make one AI call and the output still requires Human Approval.']};
const ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE='AUTHORIZE ONE NEW ADS CALL AFTER TIMEOUT';
const authorityFieldLabel=(field,language)=>({
 cta_destination:['转化目的地','CTA destination'],campaign_schedule:['投放日程','Campaign schedule'],
 creative_paid_ads_authorization:['素材授权','Creative authorization'],tracking_configuration:['追踪配置','Tracking configuration'],
}[field]?.[language==='zh'?0:1]??field);
const conflictTriggerKind=(kind,language)=>({
 STRUCTURED_REJECTION:['上游结构化拒绝状态','Structured upstream rejection status'],UNAUTHORIZED_REFERENCE:['不在Owner授权清单内的素材','Asset outside the Owner authorization list'],
 DIFFERENT_VALUE:['与Owner资料不同的上游值','Upstream value that differs from the Owner answer'],
}[kind]?.[language==='zh'?0:1]??kind);
const conflictTriggerReason=(item,language)=>item.kind==='UNAUTHORIZED_REFERENCE'&&item.reference
 ?(language==='zh'?`方案使用的素材 ${item.reference} 不在你的授权清单`:`Asset ${item.reference} used by the plan is not in your authorization list`)
 :item.kind==='STRUCTURED_REJECTION'&&item.reference
  ?(language==='zh'?`你授权清单里的素材 ${item.reference} 在上游被标为 ${item.status}`:`Asset ${item.reference} in your authorization list is marked ${item.status} upstream`)
  :null;
const conflictTriggersMarkup=(failure,language,t)=>failure?.triggers?.length?`<div class="task-conflict-triggers" data-conflict-triggers><p>${esc(language==='zh'?'阻塞原因：':'Why this is blocked:')}</p><ul>${failure.triggers.map(item=>{const reason=conflictTriggerReason(item,language);return `<li><strong>${esc(authorityFieldLabel(item.field,language))}</strong> · ${esc(outputDisplayName(item.outputType,t))} <code>${esc(item.sourcePath)}</code> · ${esc(conflictTriggerKind(item.kind,language))}${reason?`<p data-conflict-reason>${esc(reason)}</p>`:`<blockquote>${esc(item.text)}</blockquote>`}</li>`;}).join('')}</ul></div>`:'';
// Marketing / Brand rights prose is shown for reference only (Owner decision 2026-11-07); it never decides a block.
const assetRightsReferenceMarkup=(rows,language,t)=>rows?.length?`<div class="task-asset-rights-reference" data-asset-rights-reference><p>${esc(language==='zh'?'上游素材授权说明（仅供参考，不影响判定；以你在补充资料填写的授权为准）：':'Upstream asset-rights notes (reference only; your authorization in the missing-input answers decides):')}</p><ul>${rows.map(row=>`<li>${esc(outputDisplayName(row.outputType,t))} <code>${esc(row.sourcePath)}</code><blockquote>${esc(row.text)}</blockquote></li>`).join('')}</ul></div>`:'';
export const taskText=(key,language)=>labels[key]?.[language==='zh'?0:1]??key;
const setTaskResult=(element,state,message)=>{if(!element)return;element.dataset.state=state;element.textContent=message;};
export function campaignTaskCard(task,{language,t,taskDisplayName,employeeName,pill}){
 return `<div class="list-row"><div><h3>${esc(taskDisplayName(task,t))}</h3><div class="meta">${esc(employeeName(task.assignedAgentId))}</div></div>${pill(task.status,task.status==='AWAITING_APPROVAL'?'waiting':'neutral')}<a class="button ghost" href="#/task/${esc(task.id)}">${esc(taskText('open',language))} →</a></div>`;
}
export function taskDetailMarkup(d,{language,t,taskDisplayName,employeeName,fmtDate,pill}){
 const text=k=>taskText(k,language),row=(k,v)=>`<dt>${esc(text(k))}</dt><dd>${v}</dd>`;
 const unresolvedMissing=Boolean(d.missingInputRequest&&d.missingInputRequest.resolved!==true);
 const timeoutRecovery=d.adsTimeoutRecovery;
 const adsValidationFailure=d.latestAdsValidationFailure;
 const resolvedBlockedConflictRecovery=Boolean(d.authorizedBlockedRecoveryReady&&d.requiresRealResumeAuthorization);
 const awaitingResumeAuthorization=Boolean((!adsValidationFailure||resolvedBlockedConflictRecovery)
  &&d.requiresRealResumeAuthorization&&(d.missingInputRequest?.resolved===true||d.adsTimeoutRecovery));
 const authorityConflict=d.inputAuthorityFailure?.code==='ADS_HUMAN_INPUT_UPSTREAM_CONFLICT'?d.inputAuthorityFailure:null;
 const blocked=d.status==='BLOCKED'||(d.status==='READY'&&!d.canRun&&!awaitingResumeAuthorization);
 const stageName=s=>outputDisplayName({'campaign-brief':'campaign-brief','creative-package':'creative-package','ads-setup':'ads-setup-package'}[s.stageKey]??s.stageKey,t);
 return `<section class="card"><h2>${esc(taskDisplayName(d,t))}</h2><p>${esc(employeeName(d.assignedAgentId))}</p><dl>${row('campaign',`<a href="#/campaign/${esc(d.campaignId)}">${esc(d.campaignName)}</a>`)}${row('status',pill(d.status,'neutral'))}${row('created',esc(fmtDate(d.createdAt)))}${row('updated',esc(fmtDate(d.updatedAt)))}${row('priority',esc(d.priority))}</dl>
 ${blocked?`<div class="notice warn ${timeoutRecovery?'task-timeout-recovery':''}"><h3>${esc(text('blocked'))}</h3>${resolvedBlockedConflictRecovery?`<p>${esc(language==='zh'?'旧验证错误已由当前上游与Owner授权重新核验解除；请使用下方受控恢复。':'The persisted validation error is cleared by the current upstream and Owner authorization; use the controlled resume below.')}</p>`:adsValidationFailure?`<p><code>${esc(adsValidationFailure.stage)} / ${esc(adsValidationFailure.code)}</code></p><p><code>${esc(adsValidationFailure.validator)}</code></p>${adsValidationFailure.fields?.length?`<ul>${adsValidationFailure.fields.map(field=>`<li>${esc(authorityFieldLabel(field,language))}</li>`).join('')}</ul>`:''}${conflictTriggersMarkup(authorityConflict,language,t)}`:unresolvedMissing?`<a href="#/missing-input/${esc(d.id)}">${esc(text('missing'))} →</a>`:authorityConflict?`<p>${esc(text('upstreamConflict'))}</p><p><code>ADS_HUMAN_INPUT_UPSTREAM_CONFLICT</code></p><ul>${authorityConflict.fields.map(field=>`<li>${esc(authorityFieldLabel(field,language))}</li>`).join('')}</ul>${conflictTriggersMarkup(authorityConflict,language,t)}`:d.blockers.length?`<p>${esc(text('waiting'))}</p>`:timeoutRecovery?`<p><code>${esc(d.latestRunFailure?.stage??'UNKNOWN')} / ${esc(d.latestRunFailure?.code??'UNKNOWN')}</code></p><p>${esc(language==='zh'?'上一笔费用：UNKNOWN；不会自动重跑，也不需要补充资料。':'Previous cost: UNKNOWN; there is no automatic retry and no missing-input request.')}</p>`:awaitingResumeAuthorization?`<p>${esc(language==='zh'?'旧版整包比较已解除；请使用下方受控恢复，不需重新填写资料。':'The legacy whole-object comparison is cleared; use the controlled resume below without re-entering answers.')}</p>`:d.latestRunFailure?`<p><code>${esc(d.latestRunFailure.stage)} / ${esc(d.latestRunFailure.code)}</code></p>`:`<p>${esc(text('unknown'))}</p>`}</div>`:''}${assetRightsReferenceMarkup(d.assetRightsReference,language,t)}
 ${awaitingResumeAuthorization?`<div class="notice ${timeoutRecovery?'task-timeout-authorization':''}"><h3>${esc(text(timeoutRecovery?'timeoutResolved':'resolved'))}</h3><p>${esc(timeoutRecovery?(language==='zh'?'上一笔HTTP调用超时且费用UNKNOWN；本按钮只把同一任务恢复为READY，不调用Provider、不自动重跑。':'The previous HTTP call timed out with UNKNOWN cost; this button only returns the same Task to READY and never calls or automatically retries the Provider.'):(language==='zh'?'授权会绑定当前Task、原Run及已保存答案摘要；不会立即调用Provider。':'Authorization binds the current Task, original Run and saved-answer digest; it does not call the Provider.'))}</p><button class="button accent" ${timeoutRecovery?'data-authorize-ads-timeout':'data-authorize-missing-input'}>${esc(text(timeoutRecovery?'timeoutAuthorize':'authorize'))}</button></div>`:''}
 ${d.upstream.map(s=>`<div class="list-row"><div>${s.taskId?`<a href="#/task/${esc(s.taskId)}">${esc(stageName(s))} →</a>`:esc(stageName(s))} ${pill(s.taskStatus??s.status,'neutral')}${d.blockers.some(b=>b.id===s.id)?`<p>${esc(language==='zh'?'此前置阶段尚未完成并通过审批。':'This prerequisite stage has not completed with approval.')}</p>`:''}</div>${s.approvalId?`<a href="#/approvals/${esc(s.approvalId)}">${esc(text('review'))} →</a>`:''}</div>`).join('')}
 ${d.selectedAsset?advertisingCreativeMarkup(d.selectedAsset,language):''}
 ${d.status==='REVISION_REQUESTED'&&d.revision?`<h3>${esc(language==='zh'?'修改要求':'Revision Instructions')}</h3><p style="white-space:pre-wrap">${esc(d.revision.instruction)}</p>`:''}
 ${d.canRun?`<p>${esc(text('notice'))}</p><button class="button accent" data-run-task>${esc(d.status==='REVISION_REQUESTED'?(language==='zh'?`重新运行 ${employeeName(d.assignedAgentId)}`:'Run Revision'):`${text('run')} ${employeeName(d.assignedAgentId)}`)}</button>`:''}${d.formalWorkflowRetry?.eligible?`<p>${esc(text('retryNotice'))}</p><button class="button accent" data-retry-formal-task>${esc(text('retry'))}</button>`:''}<p class="task-run-result" role="status" data-task-result></p></section>`;
}
export async function mountTaskDetail(ctx,id){
 await ctx.api('/api/assets/session');
 const d=await ctx.api(`/api/tasks/${id}`);ctx.app.innerHTML=taskDetailMarkup(d,ctx);
 const button=ctx.app.querySelector('[data-run-task]');if(button)button.onclick=async()=>{
  button.disabled=true;const result=ctx.app.querySelector('[data-task-result]');setTaskResult(result,'running',taskText('running',ctx.language));
  try{const out=await ctx.api(`/api/tasks/${id}/run`,{method:'POST',body:JSON.stringify({confirmed:true})});if(out.approvalId)location.hash=`#/approvals/${out.approvalId}`;else await mountTaskDetail(ctx,id);}
  catch{await mountTaskDetail(ctx,id);setTaskResult(ctx.app.querySelector('[data-task-result]'),'failed',taskText('failed',ctx.language));}
 };
 const authorize=ctx.app.querySelector('[data-authorize-missing-input]');if(authorize)authorize.onclick=async()=>{
  if(!confirm(taskText('authorizeConfirm',ctx.language)))return;
  authorize.disabled=true;const result=ctx.app.querySelector('[data-task-result]');setTaskResult(result,'running',taskText('running',ctx.language));
  try{await ctx.api(`/api/tasks/${id}/missing-input/authorize`,{method:'POST',body:JSON.stringify({confirmed:true})});await mountTaskDetail(ctx,id);setTaskResult(ctx.app.querySelector('[data-task-result]'),'authorized',taskText('authorized',ctx.language));}
  catch{await mountTaskDetail(ctx,id);setTaskResult(ctx.app.querySelector('[data-task-result]'),'failed',taskText('failed',ctx.language));}
 };
 const timeoutAuthorize=ctx.app.querySelector('[data-authorize-ads-timeout]');if(timeoutAuthorize)timeoutAuthorize.onclick=async()=>{
  if(!confirm(taskText('timeoutConfirm',ctx.language)))return;
  timeoutAuthorize.disabled=true;const result=ctx.app.querySelector('[data-task-result]');setTaskResult(result,'running',taskText('running',ctx.language));
  try{await ctx.api(`/api/tasks/${id}/missing-input/authorize`,{method:'POST',body:JSON.stringify({confirmed:true,confirmationPhrase:ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE})});await mountTaskDetail(ctx,id);setTaskResult(ctx.app.querySelector('[data-task-result]'),'authorized',taskText('authorized',ctx.language));}
  catch{await mountTaskDetail(ctx,id);setTaskResult(ctx.app.querySelector('[data-task-result]'),'failed',taskText('failed',ctx.language));}
 };
 const retry=ctx.app.querySelector('[data-retry-formal-task]');if(retry)retry.onclick=async()=>{
  if(!confirm(taskText('retryConfirm',ctx.language)))return;
  retry.disabled=true;const result=ctx.app.querySelector('[data-task-result]');setTaskResult(result,'running',taskText('running',ctx.language));
  const control=d.formalWorkflowRetry,binding=control.binding,requestId=crypto.randomUUID();
  try{const out=await ctx.api(`/api/tasks/${id}/retry`,{method:'POST',headers:{'x-nexrep-csrf':control.csrfToken},body:JSON.stringify({...binding,requestId,confirmationPhrase:control.confirmationPhrase,csrfToken:control.csrfToken})});if(out.approvalId)location.hash=`#/approvals/${out.approvalId}`;else await mountTaskDetail(ctx,id);}
  catch{await mountTaskDetail(ctx,id);setTaskResult(ctx.app.querySelector('[data-task-result]'),'failed',taskText('failed',ctx.language));}
 };
}
