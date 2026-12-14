import {escapeHtml as esc} from './approval-renderers/shared.js';
export function costProtectionMarkup(data,language='zh'){
  const en=language==='en',text=(zh,english)=>en?english:zh;
  const groups=(label,rows)=>`<details class="card"><summary>${esc(label)}</summary>${(rows??[]).map(row=>`<div class="list-row"><span>${esc(row.id)}<br>${row.calls} ${text('次调用','calls')} · ${row.totalTokens} tokens</span><span>US$${Number(row.costUsd).toFixed(5)}${row.unknownCosts?` · ${row.unknownCosts} ${text('费用待核实','unknown costs')}`:''}</span></div>`).join('')||`<p>${text('暂无记录','No records yet')}</p>`}</details>`;
  return `<section class="card"><h2>${text('费用来源与调用保护','Cost sources and call protection')}</h2>
    <p>OpenAI · US$${Number(data.costDomains?.openai?.estimatedUsd??data.usage.costUsd).toFixed(5)} ${text('已记录金额；未知费用另计','recorded amount; unknown costs excluded')}</p>
    <p>Meta WhatsApp · ${text('独立收费，尚未对账','Separate charges; not reconciled')}</p><p>Railway · ${text('独立基础设施收费，尚未对账','Separate infrastructure charges; not reconciled')}</p>
    ${(data.anomalousTaskCalls??[]).map(item=>`<p class="notice warn">${text('异常调用提醒','Excess call warning')}: ${esc(item.taskId)} · ${item.count} ${text('次调用','calls')}</p>`).join('')}
  </section>${groups(text('每次任务费用','Cost per task'),data.perTaskUsage)}${groups(text('每段客户会话费用','Cost per customer conversation'),data.perConversationUsage)}`;
}
