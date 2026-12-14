/** Serialized UTF-8 byte counts, NOT tokenizer counts. No content/digests are
 * retained. Recognized portions are nested in contextBytes; do not sum twice. */
export function requestContextMetadata(request:{instructions:{content:string};context:unknown}){
  const bytes=(v:unknown)=>{try{return Buffer.byteLength(JSON.stringify(v??null),'utf8');}catch{return null;}};
  const context=request.context&&typeof request.context==='object'?request.context as Record<string,unknown>:{};
  const conversation=context.conversation&&typeof context.conversation==='object'?context.conversation as Record<string,unknown>:{};
  const brain=context.activeCompanyBrainRoleProjection??context.companyBrain;
  const memory=context.humanConfirmedWorkingPreferences;
  return {instructionsBytes:typeof request.instructions.content==='string'?Buffer.byteLength(request.instructions.content,'utf8'):null,contextBytes:bytes(request.context),
    brainBytes:brain==null?0:bytes(brain),historyBytes:conversation.history===undefined?null:bytes(conversation.history),memoryBytes:memory===undefined?null:bytes(memory)};
}
