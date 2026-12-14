export const employeeChatIds:readonly string[];
export function employeeChatContext(agentId?:string|null):{workspace:string|null;type:'EMPLOYEE_WORKSPACE'|'AI_TEAM';storageKey:string};
export function createRouteEpoch():()=>()=>boolean;
