const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Separate real-channel surface. Preview conversations never acquire a send button.
export async function mountWhatsAppInbox({ app, api, language,selectedConversationId=null,approvalFirst=false,onConversationSelected=null }) {
  const zh = language === "zh", label = (en, cn) => zh ? cn : en;
  let inbox;
  try { inbox = await api("/api/sales-channel/inbox"); }
  catch (error) {
    if (error?.code === "PRODUCTION_CHANNEL_NOT_CONNECTED") return;
    const warning = document.createElement("p");
    warning.setAttribute("role", "status");
    warning.textContent = label("Inbox unavailable. Refresh to check your session and connection.", "收件箱暂不可用，请刷新检查登录及连接状态。");
    app.append(warning); return;
  }
  const drafts = new Map(), pendingSends = new Map();
  const pendingReviews=new Set(), uncertainReviews=new Set(), reviewFeedback=new Map(), confirmedReviews=new Map();
  let showEpoch=0;
  const actorClass = actor => ({ CUSTOMER: "customer", HUMAN: "human", AI: "ai", SYSTEM: "system" })[actor] ?? "system";
  const actorLabel = actor => ({ CUSTOMER: label("Customer", "客户"), HUMAN: label("Human", "人工"), AI: "AI", SYSTEM: label("System", "系统") })[actor] ?? label("Unknown", "未知");
  const statusLabel = status => ({ PENDING: label("Queued — do not send again", "已排队，请勿重复发送"),
    IN_FLIGHT: label("Sending — wait for confirmation", "正在发送，请等待确认"),
    SENT: label("Accepted by Meta", "Meta 已接受"),
    AMBIGUOUS: label("Delivery unknown — do not resend; ask the operator to reconcile", "发送结果未知：请勿重发，请管理员核实"),
    PERMANENT_FAILURE: label("Send failed — no automatic retry; inspect the error before a new attempt", "发送失败：不会自动重试，请检查错误后再决定是否重新发送"),
    RETRYABLE_FAILURE: label("Send failed — no automatic retry", "发送失败：不会自动重试"),
    CANCELLED_OWNER: label("Cancelled after ownership changed", "接管状态改变，已取消发送") })[status] ?? label("Unknown state — do not resend", "未知状态，请勿重发");
  const deliveryLabel = status => ({ sent: label("sent", "已发送"), delivered: label("delivered", "已送达"), read: label("read", "已读"), failed: label("delivery failed", "投递失败") })[status] ?? label("unknown delivery", "投递状态未知");
  const groundingView = message => message.actor === "AI" && Array.isArray(message.groundingSourceRefs) && message.groundingSourceRefs.length
    ? `<details class="wa-grounding"><summary>${label("Grounding references", "依据引用")}</summary><ul>${message.groundingSourceRefs.map(item => `<li><code>${escape(item.key)}</code> · ${escape(item.verification)}</li>`).join("")}</ul></details>`
    : "";
  const host = document.createElement("section");
  host.className = "card sales-whatsapp-inbox";
  app.append(host);
  const show = async (selected = null) => {
    const ticket=++showEpoch;
    inbox = await api("/api/sales-channel/inbox");
    const detail = selected ? await api(`/api/sales-channel/conversations/${encodeURIComponent(selected)}`) : null;
    let policy=null;
    // Preserve the accepted receive-only allowlist: never probe a mutation feature
    // from that artifact or turn its deliberate 403 into an Inbox page failure.
    if((approvalFirst || detail) && detail?.receiveOnly!==true){try{policy=await api('/api/sales-channel/reply-policy');}catch(error){if(error?.code!=='REPLY_POLICY_NOT_ENABLED')throw error;}}
    if(ticket!==showEpoch)return;
    const pending = pendingSends.get(selected);
    if (pending && detail?.outbound.some(message => message.clientRequestId === pending.idempotencyKey)) pendingSends.delete(selected);
    const unresolved = detail?.outbound.some(message => ["IN_FLIGHT", "AMBIGUOUS"].includes(message.status));
    const receiveOnly = detail?.receiveOnly === true;
    const inboxModeTitle = receiveOnly ? label("WhatsApp Inbox · Receive-only UAT", "WhatsApp 收件箱 · 仅接收 UAT")
      : detail?.controlledHuman === true ? label("WhatsApp Inbox · Controlled Human UAT", "WhatsApp 收件箱 · 受控人工 UAT")
      : policy?.mode === "AI_AUTO" ? label("WhatsApp Inbox · AI Auto", "WhatsApp 收件箱 · AI 自动回复")
      : policy?.mode === "HUMAN_APPROVAL" ? label("WhatsApp Inbox · Human Approval", "WhatsApp 收件箱 · 人工审批")
      : label("WhatsApp Inbox", "WhatsApp 收件箱");
    const openSignals = detail?.handoffSignals?.filter(signal => signal.state === "OPEN") ?? [];
    const canSend = !receiveOnly && policy?.mode!=='OFF' && detail?.outboundEnabled === true && detail.freeFormWindowOpen && !unresolved;
    const modes=[['OFF',label('OFF · receive and save only','OFF · 仅接收和保存')],['AI_AUTO',label('AI Auto · grounded Sales replies','AI Auto · 根据 Brain 回复')],['WORKFLOW_AUTO',label('Workflow Auto · Owner rules','Workflow Auto · Owner 规则')],['HUMAN_APPROVAL',label('Human Approval · review each draft','Human Approval · 逐条审批草稿')],['HUMAN_ONLY',label('Human Only · no automatic replies','Human Only · 禁止自动回复')]];
    const queue=policy?.drafts??[];
    // Existing history is oldest-first and capped. Authorized pending drafts
    // already returned by reply-policy must remain reachable even beyond it.
    const confirmed=[...confirmedReviews.values()].filter(d=>d.conversationId===detail?.id);
    const reviewDecisions=approvalFirst&&detail
      ? [...queue.filter(d=>d.conversationId===detail.id),...confirmed.filter(d=>!queue.some(q=>q.id===d.id)),...(detail.decisions??[]).filter(d=>!queue.some(q=>q.id===d.id)&&!confirmed.some(c=>c.id===d.id))]
      : detail?.decisions??[];
    if(approvalFirst&&detail)detail.decisions=reviewDecisions;
    const queueRows=queue.filter(d=>d.conversationId!==detail?.id).map(d=>`<li><button class="button ghost wa-draft-link" data-wa-open="${escape(d.conversationId)}">${label('View draft','查看待审批草稿')} · ${escape(inbox.find(c=>c.id===d.conversationId)?.displayName||label('Test conversation','测试对话'))}<span>${escape(d.text??'')}</span></button></li>`).join('');
    const decisions=detail?.decisions?.length?`<section class="wa-decisions" data-wa-approval-section aria-label="${label('Draft review and processing results','草稿审批及处理结果')}"><h3>${label('AI / Workflow processing','AI / Workflow 处理')}</h3><ul>${detail.decisions.map(d=>`<li data-wa-decision="${escape(d.id)}"><p class="wa-decision-state">${escape(d.mode)} · ${escape(d.status)}</p>${d.text?`<p class="wa-draft-text">${escape(d.text)}</p>`:''}${d.status==='DRAFT'?`<div class="wa-review-actions"><button class="button accent" data-wa-review="${escape(d.id)}" data-choice="approve" ${detail.ownerMode!=='AI'||d.ownershipRevision!==detail.revision||d.policyRevision!==policy?.revision||pendingReviews.has(d.id)||uncertainReviews.has(d.id)?'disabled':''}>${label('Approve exact draft','批准此草稿')}</button><button class="button ghost" data-wa-review="${escape(d.id)}" data-choice="reject" ${detail.ownerMode!=='AI'||d.ownershipRevision!==detail.revision||d.policyRevision!==policy?.revision||pendingReviews.has(d.id)||uncertainReviews.has(d.id)?'disabled':''}>${label('Reject draft','拒绝草稿')}</button></div>`:''}<p role="status" aria-live="polite" data-wa-review-feedback>${escape(reviewFeedback.get(d.id)??'')}</p></li>`).join('')}</ul></section>`:'';
    host.innerHTML = `<div class="section-head"><h2>${escape(inboxModeTitle)}</h2><div class="wa-header-actions"><button class="button ghost" data-wa-refresh>${label("Refresh status", "刷新状态")}</button>${approvalFirst&&policy?`<button class="button ghost" type="button" data-wa-off>${label('Turn automatic replies OFF','紧急关闭自动回复')}</button>`:''}</div></div>
      <p class="meta">${label("Sending requires Human ownership. Outside the 24-hour service window, an approved template is required; free-form sends are blocked.", "发送前必须由人工接管。超过 24 小时客户服务窗口需已批准的模板；自由文本发送会被阻止。")}</p>
      <p role="status" aria-live="polite" data-wa-feedback></p>
      ${approvalFirst&&detail?`<h3 class="wa-conversation-heading">${escape(detail.displayName||detail.externalContactId)} · ${escape(detail.ownerMode)}</h3>${decisions}`:''}
      ${approvalFirst&&policy?`<section class="wa-approval-queue" aria-label="${label('Pending approvals','待审批队列')}">${detail?`<details><summary>${label('Other pending drafts','其他待审批草稿')} (${queue.filter(d=>d.conversationId!==detail.id).length})</summary>`:`<h3>${label('Pending drafts','待审批草稿')} (${queue.length})</h3>`}${queueRows?`<ul>${queueRows}</ul>`:`<p class="meta">${label('No other pending draft. Refresh after a new message.','暂无其他待审批草稿。新消息到达后可刷新状态。')}</p>`}${detail?'</details>':''}</section>`:''}
      ${approvalFirst&&policy?`<details class="wa-reply-settings"><summary>${label('Reply settings','回复设置')} · ${escape(policy.mode)}</summary>`:''}
      ${policy?`<section aria-label="${label('Reply controls','回复控制')}"><h3>${label('Reply mode','回复模式')}</h3>
      <p class="meta">${label('Human takeover blocks new automation in every mode. OFF cancels queued work, but cannot recall an already submitted request. Changing mode never replays earlier messages.','真人接管优先于所有自动模式。OFF 取消排队任务，但无法撤回已提交请求。切换模式不会重新处理旧消息。')}</p>
      <form data-wa-policy><label>${label('Mode','模式')}<select name="mode">${modes.map(([value,text])=>`<option value="${value}" ${value===policy.mode?'selected':''}>${text}</option>`).join('')}</select></label>
      <details><summary>${label('Workflow keyword rules · first match wins','Workflow 关键词规则 · 按顺序首条命中')}</summary>
      <p>${label('Literal keyword matching only. Unknown or critical requests ask Human. Mark any consequential reply for approval. These channel rules do not replace the existing Company Brain sales workflow.','仅匹配字面关键词；未匹配或关键请求交给人工。涉及重要动作的回复必须勾选审批；这里的接线规则不替代既有 Company Brain 销售流程。')}</p>
      <div data-wa-rules></div><button class="button ghost" type="button" data-wa-add-rule>${label('Add keyword rule','添加关键词规则')}</button></details>
      <button class="button accent" type="submit">${label('Save reply policy','保存回复设置')}</button>
      ${approvalFirst?'':`<button class="button ghost" type="button" data-wa-off>${label('Turn automatic replies OFF','紧急关闭自动回复')}</button>`}</form>
      ${!policy.aiPreparationEnabled?`<p role="status">${label('AI preparation is locked by the runtime permission gate. Selecting AI mode will not call a provider.','运行时许可尚未开启 AI 准备；选择 AI 模式不会调用模型。')}</p>`:''}</section>`:''}
      ${approvalFirst&&policy?'</details>':''}
      ${approvalFirst&&detail?`<details class="wa-contact-picker"><summary>${label('Contacts','联系人')} (${inbox.length})</summary>`:''}
      <div class="detail-list">${inbox.length ? inbox.map(row => `<button class="button ghost" data-wa-open="${escape(row.id)}">${escape(row.displayName || row.externalContactId)} · ${escape(row.ownerMode)}</button>`).join("") : `<p>${label("No customer conversations yet.", "暂无客户对话。")}</p>`}</div>
      ${approvalFirst&&detail?'</details>':''}
      ${detail ? `${approvalFirst?'':`<h3>${escape(detail.displayName || detail.externalContactId)} · ${escape(detail.ownerMode)}</h3>`}
      ${receiveOnly ? `<p role="status">${label("Receive-only UAT: Inbox and CRM persistence only. AI, reply preparation, sending and Resume AI are disabled.", "仅入库 UAT：只保存 Inbox／CRM；AI、回复准备、发送及恢复 AI 均关闭。")}</p>` : detail.outboundEnabled !== true ? `<p role="status">${label("Outbound is disabled. Messages can be prepared, but nothing will be sent to customers. Separate Human approval is required to enable sending.", "发送已禁用。可以准备回复，但不会向客户发送任何消息；开启发送需另一次 Human 批准。")}</p>` : ""}
      ${detail.processing?.length ? `<ul>${detail.processing.map(row => `<li>${escape(row.status)} · ${escape(row.errorCode)}</li>`).join("")}</ul>` : ""}
      ${approvalFirst?`<details class="wa-history"><summary>${label('Conversation history','对话记录')} (${detail.messages.length})</summary>`:''}
      <div class="sales-timeline">${detail.messages.map(m => `<article class="sales-message ${actorClass(m.actor)}"><header><strong>${escape(actorLabel(m.actor))}</strong><small>${escape(m.occurredAt)}</small></header><p>${escape(m.text)}</p></article>`).join("")}</div>
      ${approvalFirst?'</details>':''}
      <h3>${label("Outbound status", "发送状态")}</h3><ul>${detail.outbound.map(m => `<li>${escape(actorLabel(m.actor))} · ${escape(statusLabel(m.status))}${m.deliveryStatus ? ` · ${escape(deliveryLabel(m.deliveryStatus))}` : ""}<small>${escape(m.status)}${m.errorCode ? ` · ${escape(m.errorCode)}` : ""}</small><p>${escape(m.text)}</p>${groundingView(m)}</li>`).join("")}</ul>
      ${approvalFirst?'':decisions}
      ${detail.ownerMode === "HUMAN" ? `${unresolved ? `<p role="status">${label("An earlier send is unresolved. Sending and Resume AI are blocked until its status is reconciled.", "上一条发送尚未确认。核实结果前，发送和恢复 AI 均被阻止。")}</p>` : ""}<form data-wa-send><label>${label("Message to customer", "发给客户的消息")}<textarea name="text" required maxlength="4096" ${canSend ? "" : "disabled"}></textarea></label><button class="button accent" type="submit" ${canSend ? "" : "disabled"}>${label("Send as Human", "人工发送")}</button></form>
      ${openSignals.map(signal => `<form data-wa-resolve data-signal="${escape(signal.signalId)}" data-handoff="${escape(signal.handoffId)}"><label>${label("Record Human resolution before Resume AI", "恢复 AI 前，请记录人工处理结果")} · ${escape(signal.type)}<textarea name="resolution" required maxlength="500"></textarea></label><button class="button ghost" type="submit">${label("Confirm Human resolution", "确认人工已处理")}</button></form>`).join("")}
      <form data-wa-resume><label>${label("Reason for resuming AI (Sales safety checks still apply)", "恢复 AI 的原因（仍须通过销售安全检查）")}<textarea name="reason" required maxlength="500" ${receiveOnly ? "disabled" : ""}></textarea></label><button class="button ghost" type="submit" ${receiveOnly || unresolved || openSignals.length ? "disabled" : ""}>${label("Resume AI", "恢复 AI")}</button></form>`
      : `<button class="button accent" data-wa-takeover>${label("Take over · stop AI outbound", "人工接管 · 停止 AI 发送")}</button>`}` : ""}`;
    const feedback = host.querySelector("[data-wa-feedback]");
    const draft = drafts.get(selected) ?? { text: "", reason: "" };
    host.querySelectorAll("textarea").forEach(input => {
      if(input.closest('[data-wa-policy]'))return;
      input.value = draft[input.name] ?? "";
      input.oninput = () => { draft[input.name] = input.value; drafts.set(selected, draft); };
    });
    const errorText = error => `${error?.status >= 400 && error?.status < 500
      ? label("Request rejected. Correct the input or refresh ownership/channel status before trying again.", "请求被拒绝。请修正输入或刷新接管／连接状态后再操作。")
      : label("Result uncertain. Refresh status before trying again; do not resend with a new message key.", "结果尚不确定。请先刷新状态；勿以新的消息标识重复发送。")}${error?.code ? ` (${error.code})` : ""}`;
    if(policy){
      const container=host.querySelector('[data-wa-rules]'),rules=structuredClone(policy.rules);
      const drawRules=()=>{
        container.innerHTML=rules.map((r,index)=>`<fieldset data-rule="${index}"><legend>${label('Rule','规则')} ${index+1}</legend><label>${label('Keyword','关键词')}<input name="keyword" maxlength="160" required value="${escape(r.keyword)}"></label><label>${label('Match','匹配')}<select name="match"><option value="EXACT" ${r.match==='EXACT'?'selected':''}>${label('Exact message','完整消息')}</option><option value="CONTAINS" ${r.match==='CONTAINS'?'selected':''}>${label('Contains keyword','包含关键词')}</option></select></label><label>${label('Owner approved reply','Owner 确认回复')}<textarea name="reply" required maxlength="4096">${escape(r.reply)}</textarea></label><label><input name="approvalRequired" type="checkbox" ${r.approvalRequired?'checked':''}>${label('Require Human Approval','必须人工审批')}</label><button type="button" class="button ghost" data-rule-remove="${index}">${label('Remove rule','移除此规则')}</button></fieldset>`).join('');
        container.querySelectorAll('[data-rule]').forEach(field=>field.addEventListener('input',event=>{const r=rules[Number(field.dataset.rule)],input=event.target;if(input.name)r[input.name]=input.type==='checkbox'?input.checked:input.value;}));
        container.querySelectorAll('[data-rule-remove]').forEach(b=>b.onclick=()=>{rules.splice(Number(b.dataset.ruleRemove),1);drawRules();});
        host.querySelector('[data-wa-add-rule]').disabled=rules.length>=20;
      };
      drawRules();host.querySelector('[data-wa-add-rule]').onclick=()=>{if(rules.length<20){rules.push({id:crypto.randomUUID(),keyword:'',match:'EXACT',reply:'',approvalRequired:true});drawRules();container.querySelector('fieldset:last-child input')?.focus();}};
      const save=async(mode,button)=>{button.disabled=true;try{const result=await api('/api/sales-channel/reply-policy',{method:'POST',body:JSON.stringify({expectedRevision:policy.revision,mode,rules})});await show(selected);if(result.inFlightMayComplete)host.querySelector('[data-wa-feedback]').textContent=label('OFF is active. An earlier send remains unresolved; do not resend.','OFF 已生效；先前发送仍未确认，请勿重发。');}catch(error){feedback.textContent=errorText(error);button.disabled=false;}};
      host.querySelector('[data-wa-policy]').onsubmit=event=>{event.preventDefault();save(new FormData(event.currentTarget).get('mode'),event.currentTarget.querySelector('[type=submit]'));};
      // OFF uses last saved valid rules, so an incomplete editor cannot block emergency stop.
      host.querySelector('[data-wa-off]').onclick=async event=>{event.currentTarget.disabled=true;try{await api('/api/sales-channel/reply-policy',{method:'POST',body:JSON.stringify({expectedRevision:policy.revision,mode:'OFF',rules:policy.rules})});await show(selected);}catch(error){feedback.textContent=errorText(error);event.currentTarget.disabled=false;}};
      host.querySelectorAll('[data-wa-review]').forEach(button=>button.onclick=async()=>{
        const id=button.dataset.waReview;
        if(button.disabled||pendingReviews.has(id)||uncertainReviews.has(id))return;
        pendingReviews.add(id);
        host.querySelectorAll('[data-wa-review]').forEach(b=>{if(b.dataset.waReview===id)b.disabled=true;});
        const notice=button.closest('[data-wa-decision]').querySelector('[data-wa-review-feedback]');
        notice.textContent=label('Submitting this decision. Do not click again.','正在提交此决定，请勿重复点击。');
        let submitted=false;
        try{
          const decision=detail.decisions.find(d=>d.id===id);
          const result=await api(`/api/sales-channel/reply-drafts/${encodeURIComponent(decision.id)}/review`,{method:'POST',body:JSON.stringify({expectedPolicyRevision:policy.revision,expectedOwnershipRevision:detail.revision,approve:button.dataset.choice==='approve'})});
          submitted=true;pendingReviews.delete(id);
          if(['APPROVED','REJECTED'].includes(result?.status))confirmedReviews.set(id,{...decision,status:result.status});
          reviewFeedback.set(id,button.dataset.choice==='approve'?label('Approval submitted. Check the outbound status; do not approve again.','审批已提交。请查看发送状态，不要再次批准。'):label('Draft rejected. No send was requested.','草稿已拒绝，未请求发送。'));
          await show(selected);
        }catch(error){
          pendingReviews.delete(id);uncertainReviews.add(id);
          const message=submitted?label('Approval was submitted but display refresh failed. Refresh status; do not approve again.','审批已提交，但显示刷新失败。请刷新状态，不要再次批准。'):errorText(error);
          reviewFeedback.set(id,message);notice.textContent=message;feedback.textContent=message;
        }
      });
    }
    host.querySelector("[data-wa-refresh]").onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try { await show(selected); } catch (error) { feedback.textContent = errorText(error); button.disabled = false; }
    };
    host.querySelectorAll("[data-wa-open]").forEach(button => { button.onclick = () => {
      if(onConversationSelected){onConversationSelected(button.dataset.waOpen);return;}
      void show(button.dataset.waOpen).catch(error => { feedback.textContent = errorText(error); });
    }; });
    if (!detail) return;
    const endpoint = `/api/sales-channel/conversations/${encodeURIComponent(detail.id)}`;
    const command = async (action, input, button) => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await api(`${endpoint}/${action}`, { method: "POST", body: JSON.stringify({ expectedRevision: detail.revision, ...input }) });
        if (action === "send") { pendingSends.delete(detail.id); drafts.set(detail.id, { ...draft, text: "" }); }
        await show(detail.id);
      } catch (error) {
        if (action === "send" && error?.status >= 400 && error?.status < 500) pendingSends.delete(detail.id);
        feedback.textContent = errorText(error); button.disabled = false;
      }
    };
    host.querySelector("[data-wa-takeover]")?.addEventListener("click", event => command("takeover", {}, event.currentTarget));
    host.querySelector("[data-wa-resume]")?.addEventListener("submit", event => {
      event.preventDefault();
      command("resume", { reason: new FormData(event.currentTarget).get("reason") }, event.currentTarget.querySelector("button"));
    });
    host.querySelectorAll("[data-wa-resolve]").forEach(form => form.addEventListener("submit", event => {
      event.preventDefault();
      command("resolve", { signalId: form.dataset.signal, handoffId: form.dataset.handoff,
        reason: new FormData(form).get("resolution") }, form.querySelector("button"));
    }));
    host.querySelector("[data-wa-send]")?.addEventListener("submit", event => {
      event.preventDefault();
      const text = String(new FormData(event.currentTarget).get("text")).trim();
      if (!text) { feedback.textContent = label("Enter a message before sending.", "请先填写消息，再发送。"); return; }
      // Preserve the same key/text on an uncertain HTTP result. No automatic resend.
      const submitted = pendingSends.get(detail.id);
      if (submitted && submitted.text !== text) {
        feedback.textContent = label("Refresh and resolve the previous send before changing the message.", "请先刷新并确认上一次发送结果，再修改消息。"); return;
      }
      const attempt = submitted ?? { text, idempotencyKey: crypto.randomUUID() };
      pendingSends.set(detail.id, attempt);
      command("send", attempt, event.currentTarget.querySelector("button"));
    });
  };
  try { await show(selectedConversationId); } catch { host.textContent = label("Inbox unavailable. Refresh to check the channel.", "收件箱暂不可用，请刷新检查连接。"); }
}
