import type {ExtensionApi} from '../../../deploy/railway/classroom/contracts.js';
import raw from './settings.js';
import {EmployeeInputError, bookingReport, chat, intro, normalizeSettings, profile} from './employee-logic.js';
// Sample AI employee API. It answers from api/settings.js and reads bookings through the host's booking port
// (capability booking.read). It never calls AI, sends messages, creates ads or writes data. The host has
// already checked the Owner session, License, Host, Origin and CSRF before this runs.
const {settings}=normalizeSettings(raw);
export const handle:ExtensionApi['handle']=async(request,context)=>{
  const path=request.path;
  try{
    if(path==='/profile'&&request.method==='GET')return{status:200,body:profile(settings)};
    if(path==='/'&&request.method==='GET')return{status:200,body:intro(settings)};
    if(path==='/chat'&&request.method==='POST')return{status:200,body:chat(settings,request.body)};
    if(path==='/report'&&request.method==='POST')return{status:200,body:bookingReport(settings,await context.booking.list(),new Date(),request.body as Record<string,unknown>)};
    if(['/','/profile','/chat','/report'].includes(path))return{status:405,body:{code:'METHOD_NOT_ALLOWED'}};
    return{status:404,body:{code:'NOT_FOUND'}};
  }catch(error){
    if(error instanceof EmployeeInputError)return{status:400,body:{code:error.code}};
    throw error;
  }
};
