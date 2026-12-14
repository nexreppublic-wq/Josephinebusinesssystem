export const employeeChatIds=Object.freeze(['marketing-manager','brand-ambassador','ads-specialist','sales-consultant']);
export function employeeChatContext(agentId=null){
  if(agentId!==null&&agentId!==undefined&&!employeeChatIds.includes(agentId))throw Error('EMPLOYEE_CHAT_ROUTE_INVALID');
  const workspace=agentId??null;
  return {workspace,type:workspace?'EMPLOYEE_WORKSPACE':'AI_TEAM',storageKey:`nexrep-conversation-${workspace||'team'}`};
}
/** A stale load/poll/send completion must never render into the next employee page. */
export function createRouteEpoch(){let epoch=0;return ()=>{const mine=++epoch;return ()=>epoch===mine;};}
