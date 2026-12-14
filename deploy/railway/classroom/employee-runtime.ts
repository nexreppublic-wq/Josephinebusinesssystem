import type {ApplicationDatabase} from '../../../database/database.js';
import {DiscussionBrainReader} from '../../../core/company-brain/discussion-brain-reader.js';
import {discussionBrainDemand} from '../../../core/company-brain/discussion-brain-demand.js';
import type {BookingPort} from './contracts.js';
import type {EmployeeDefinition} from './registry.js';
import {ClassroomError} from './booking.js';

export interface BookingAssistantProvider {
  readonly providerKey:string;
  generate(input:{employee:EmployeeDefinition;message:string;brain:unknown;availability:unknown[]}):Promise<{reply:string;requiresHuman:boolean}>;
}
/** Offline-only provider used by pre-class Host validation. It performs no network or paid call. */
export class StubBookingAssistantProvider implements BookingAssistantProvider {
  readonly providerKey='offline-stub';
  async generate(){return{reply:'我可以根据现有资料提出预约建议；新增、修改或取消仍须由负责人本人确认。',requiresHuman:true};}
}
export class BookingAssistantRuntime {
  constructor(readonly db:ApplicationDatabase,readonly booking:BookingPort,readonly employee:EmployeeDefinition,readonly provider:BookingAssistantProvider){
    if(employee.id!=='booking-assistant'||employee.tools.join()!=='booking.read')throw new ClassroomError('EXTENSION_EMPLOYEE_CAPABILITY_REJECTED');
  }
  async recommend(value:unknown){
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).join()!=='message')throw new ClassroomError('BOOKING_ASSISTANT_FIELDS_INVALID',400);
    const message=(value as {message?:unknown}).message;if(typeof message!=='string'||!message.trim()||message.length>2000)throw new ClassroomError('BOOKING_ASSISTANT_MESSAGE_INVALID',400);
    const demand=discussionBrainDemand(message),brain=await new DiscussionBrainReader(this.db).read(this.employee.brainProfile,demand,message);
    const availability=(await this.booking.list()).map(item=>({id:item.id,serviceName:item.serviceName,startsAt:item.startsAt,endsAt:item.endsAt,timezone:item.timezone,status:item.status}));
    const result=await this.provider.generate({employee:this.employee,message,brain:brain.brain,availability});
    if(!result||typeof result.reply!=='string'||typeof result.requiresHuman!=='boolean')throw new ClassroomError('BOOKING_ASSISTANT_PROVIDER_INVALID',503);
    return{reply:result.reply,requiresHuman:true,writePerformed:false,provider:this.provider.providerKey};
  }
}
