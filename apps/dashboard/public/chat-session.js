/** "Start new conversation" helpers. Closing only marks the old conversation
 * CLOSED on the server; its messages, Campaign, Task and Approval stay for audit.
 * The next message then starts a fresh conversation with no Campaign or Task. */
export function isOpenConversation(conversation){
  return Boolean(conversation?.id)&&(conversation.status===undefined||conversation.status==='OPEN');
}
export function newConversationButtonMarkup({t,esc}){
  return `<button type="button" class="button ghost" data-chat-new-conversation>${esc(t('chat.newConversation'))}</button>`;
}
/** Extra controls under an orchestrator reply whose Task/Campaign is finished. */
export function conversationLockMarkup(item,{t,esc}){
  // Replies saved before v2.3.2 carry only the old English reason text.
  const legacy=item?.senderType==='SYSTEM'&&/^Task is already CANCELLED\.?$/.test(String(item?.content??'').trim());
  const lock=item?.metadata?.conversationLock??(legacy?'TASK_CANCELLED':null);
  if(lock!=='TASK_CANCELLED'&&lock!=='CAMPAIGN_CLOSED')return '';
  return `<div class="chat-preference-actions"><span class="meta">${esc(t(lock==='TASK_CANCELLED'?'chat.lockedTaskCancelled':'chat.lockedCampaignClosed'))}</span><button type="button" class="button accent" data-chat-new-conversation>${esc(t('chat.newConversation'))}</button></div>`;
}
/** Returns null (no current conversation) after the server confirmed the close,
 * or when there was nothing persisted to close. Throws on any other failure. */
export async function startNewConversation({api,conversation,storage,storageKey}){
  if(conversation?.id&&conversation.createdAt&&isOpenConversation(conversation)){
    await api(`/api/conversations/${encodeURIComponent(conversation.id)}/close`,{method:'POST',body:'{}'});
  }
  try{storage?.removeItem(storageKey);}catch{/* Storage is a convenience only. */}
  return null;
}
