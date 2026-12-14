import type {Booking} from './booking.js';
export interface ExtensionRequest {method:string;path:string;body:unknown}
export interface BookingPort {list():Promise<Booking[]>;get(id:string):Promise<Booking>;create(value:unknown):Promise<Booking>;update(id:string,value:unknown):Promise<Booking>;cancel(id:string,value:unknown):Promise<Booking>}
export interface ExtensionContext {readonly booking:BookingPort}
export interface ExtensionResponse {status:number;body:unknown}
export interface ExtensionApi {handle(request:ExtensionRequest,context:ExtensionContext):Promise<ExtensionResponse>}
