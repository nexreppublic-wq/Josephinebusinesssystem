import type {ExtensionApi} from '../../../deploy/railway/classroom/contracts.js';
// Editable student API. Authentication, CSRF, License and scoped SQL stay in the host.
export const handle:ExtensionApi['handle']=async(request,context)=>{
  if(request.path==='/'&&request.method==='GET')return{status:200,body:{bookings:await context.booking.list()}};
  if(request.path==='/'&&request.method==='POST')return{status:201,body:await context.booking.create(request.body)};
  const match=request.path.match(/^\/([a-f0-9-]{36})(\/cancel)?$/i);
  if(match){const id=match[1]!;if(!match[2]&&request.method==='GET')return{status:200,body:await context.booking.get(id)};if(!match[2]&&request.method==='PATCH')return{status:200,body:await context.booking.update(id,request.body)};if(match[2]&&request.method==='POST')return{status:200,body:await context.booking.cancel(id,request.body)};}
  return{status:404,body:{code:'NOT_FOUND'}};
};
