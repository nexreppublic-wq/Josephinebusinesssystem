function list(items,esc){return items?.length?`<ul>${items.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:'';}
function section(title,content){return content?`<section class="strategy-section"><h4>${title}</h4>${content}</section>`:'';}
function stateIcon(state){return state==='SUCCEEDED'?'✓':state==='RUNNING'?'●':state==='FAILED'||state==='UNKNOWN_PROVIDER_OUTCOME'?'!':state==='NOT_USED'?'–':'○';}

export function ownerStrategySessionMarkup(view,{t,esc,employeeName}){
  const progress=`<ol class="strategy-progress">${view.progress.map(step=>`<li class="${String(step.state).toLowerCase()}"><i>${stateIcon(step.state)}</i><span>${esc(t(`strategy.progressState.${step.state}`,{step:t(`strategy.step.${step.key}`)}))}</span></li>`).join('')}</ol>`;
  const warnings=view.warnings.map(code=>`<p class="strategy-warning">${esc(t(`strategy.warning.${code}`))}</p>`).join('');
  const contributors=view.contributors.length?`<div class="strategy-contributors"><strong>${esc(t('strategy.contributors'))}</strong><div>${view.contributors.map(agentId=>`<span class="strategy-badge">${esc(employeeName(agentId))}</span>`).join('')}</div></div>`:'';
  const sourceMeta=view.evidence.meta.used&&view.evidence.meta.since&&view.evidence.meta.until
    ?`${view.evidence.meta.since} – ${view.evidence.meta.until} · ${esc(t(`strategy.freshness.${view.evidence.meta.freshness}`))}`
    :esc(t('strategy.sourceUnavailable'));
  const sources=`<details class="strategy-sources"><summary>${esc(t('strategy.viewSources'))}</summary><dl><div><dt>${esc(t('strategy.sourceCompanyBrain'))}</dt><dd>${esc(view.evidence.companyBrain.versionLabel)} · ${esc(t(`strategy.brain.${view.evidence.companyBrain.reviewStatus}`))}</dd></div><div><dt>${esc(t('strategy.sourceMetaAds'))}</dt><dd>${sourceMeta}</dd></div></dl></details>`;
  let body=progress;
  if(view.answer){const a=view.answer;body+=`<article class="strategy-answer"><header><span class="status-pill live">${esc(t('strategy.completed'))}</span><h3>${esc(a.title)}</h3></header>${section(esc(t('strategy.executiveSummary')),`<p>${esc(a.executiveSummary)}</p>`)}${section(esc(t('strategy.currentSituation')),list(a.businessContextUsed,esc))}${section(esc(t('strategy.recommendedStrategy')),`<p>${esc(a.recommendedStrategy)}</p>`)}${section(esc(t('strategy.priorityActions')),`<ol>${a.priorityActions.map(item=>`<li><strong>${esc(item.action)}</strong><p>${esc(item.rationale)}</p>${item.ownerDecisionRequired?`<small>${esc(t('strategy.ownerDecision'))}</small>`:''}</li>`).join('')}</ol>`)}${section(esc(t('strategy.contentStrategy')),`<p>${esc(a.contentStrategy.summary)}</p>${list(a.contentStrategy.directions,esc)}`)}${section(esc(t('strategy.adsStrategy')),`<p>${esc(a.adsStrategy.summary)}</p>${list(a.adsStrategy.recommendations,esc)}${list(a.adsStrategy.evidenceLimitations,esc)}`)}${section(esc(t('strategy.measurementPlan')),`<ul>${a.measurementPlan.map(item=>`<li><strong>${esc(item.metric)}</strong>${item.target?` · ${esc(item.target)}`:''}<p>${esc(item.dataSource)}${item.limitation?` · ${esc(item.limitation)}`:''}</p></li>`).join('')}</ul>`)}${section(esc(t('strategy.assumptionsUnknowns')),list([...a.assumptions,...a.unknowns],esc))}${section(esc(t('strategy.risks')),list(a.risks,esc))}${section(esc(t('strategy.ownerDecisionsRequired')),list(a.ownerDecisionsRequired,esc))}${contributors}${warnings}${sources}</article>`;}
  else if(view.failure){body+=`<div class="strategy-failure"><h3>${esc(t('strategy.incomplete'))}</h3><p>${esc(view.failure.kind==='UNKNOWN_PROVIDER_OUTCOME'?t('strategy.unknownOutcome'):t('strategy.failed'))}</p>${view.failure.possiblePriorCost?`<p class="strategy-warning">${esc(t('strategy.retryCostWarning'))}</p>`:''}<button class="button accent" data-strategy-retry="${esc(view.sessionId)}">${esc(t('strategy.retry'))}</button></div>${contributors}${warnings}${sources}`;}
  else body+=`${contributors}${warnings}${sources}`;
  return `<article class="owner-strategy-session">${body}</article>`;
}

export function bindOwnerStrategyRetry(root,{api,t,notify,onUpdated}){
  root.querySelectorAll('[data-strategy-retry]').forEach(button=>button.addEventListener('click',async()=>{
    if(!confirm(t('strategy.retryConfirm')))return;
    button.disabled=true;
    try{const updated=await api(`/api/advisory-sessions/${button.dataset.strategyRetry}/retry`,{method:'POST',body:JSON.stringify({confirm:true,possiblePriorCostAcknowledged:true})});notify(t('strategy.retryQueued'));await onUpdated(updated);}
    catch(error){notify(error instanceof Error?error.message:t('error.title'));button.disabled=false;}
  }));
}
