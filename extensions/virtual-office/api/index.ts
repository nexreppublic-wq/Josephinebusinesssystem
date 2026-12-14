import type {ExtensionApi} from '../../../deploy/railway/classroom/contracts.js';
// Virtual office API: read-only, declares no capability and touches nothing.
// The page reads AI employee status from the dashboard's own GET /api/home in the browser;
// the host has already checked the Owner session, License, Host and Origin before this runs.
export const handle:ExtensionApi['handle']=async(request)=>{
  if(request.path==='/'&&request.method==='GET')return{status:200,body:{extension:'virtual-office',mode:'READ_ONLY',statusSource:'/api/home'}};
  if(request.path==='/')return{status:405,body:{code:'METHOD_NOT_ALLOWED'}};
  return{status:404,body:{code:'NOT_FOUND'}};
};
