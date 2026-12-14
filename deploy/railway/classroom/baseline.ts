import {readFile} from 'node:fs/promises';import type {ApplicationDatabase} from '../../../database/database.js';
export async function verifyClassroomBookingBaseline(db:ApplicationDatabase){
 const r=(await db.query<{comment:string|null}>("SELECT obj_description(to_regclass('public.student_bookings'),'pg_class') AS comment")).rows[0];
 if(r?.comment!=='NEXREP_CLOUD_CLASSROOM_BOOKING_V1')throw Error('CLASSROOM_BASELINE_FRESH_INSTALL_REQUIRED');
 const rows=(await db.query<{column_name:string}>("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='student_bookings' ORDER BY ordinal_position")).rows;
 if(rows.map(r=>r.column_name).join()!=='id,workspace_id,client_request_id,request_digest,service_name,contact_name,starts_at,ends_at,timezone,notes,status,revision,created_at,updated_at')throw Error('CLASSROOM_BASELINE_SCHEMA_MISMATCH');
 return{status:'VERIFIED' as const,runtimeMigrations:0 as const};
}
/** Only called alongside an approved NEW installation's existing 0001–0034 initialization. */
export async function initializeFreshClassroomBookingBaseline(db:ApplicationDatabase){
 const before=(await db.query<{present:boolean}>("SELECT to_regclass('public.student_bookings') IS NOT NULL AS present")).rows[0]?.present;
 if(before)throw Error('CLASSROOM_BASELINE_ALREADY_EXISTS');
 const sql=await readFile(new URL('./booking-schema.sql',import.meta.url),'utf8');
 await db.transaction(async tx=>{await tx.exec(sql);});
 return verifyClassroomBookingBaseline(db);
}
