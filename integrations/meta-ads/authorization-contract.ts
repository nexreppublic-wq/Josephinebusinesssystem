import {z} from 'zod';
import {MetaIdSchema} from '../../schemas/meta/v1/meta.schema.js';
export const MetaAccountChoiceSchema=z.object({id:MetaIdSchema,name:z.string().min(1).max(300),businessId:MetaIdSchema.nullable(),businessName:z.string().max(300).nullable()}).strict();
export type MetaAccountChoice=z.infer<typeof MetaAccountChoiceSchema>;
export type MetaAuthorizationErrorCode='CONFIGURATION_REQUIRED'|'AUTHORIZATION_NOT_ENABLED'|'AUTH_DENIED'|'STATE_INVALID'|'AUTH_EXPIRED'|'AUTH_PERMISSION_MISSING'|'AUTH_PROVIDER_ERROR'|'ACCOUNT_SELECTION_INVALID';
export class MetaAuthorizationError extends Error {constructor(readonly code:MetaAuthorizationErrorCode){super('Meta authorization could not be completed.');}}
/** No implicit global transport. Real implementation needs explicit next-phase
 * owner authorization and GET/discovery policy. No Insights calls in this port. */
export interface MetaAuthorizationPort {
 evidenceKind:'REAL'|'MOCK';
 exchangeCode(code:string):Promise<{token:string;expiresAt:string|null}>;
 permissions(token:string):Promise<string[]>;
 discoverAccounts(token:string):Promise<MetaAccountChoice[]>;
 verifyAccount(token:string,accountId:string):Promise<MetaAccountChoice>;
}
export class DisabledMetaAuthorizationPort implements MetaAuthorizationPort {
 readonly evidenceKind='REAL' as const;
 async exchangeCode(_code:string):Promise<never>{throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');}
 async permissions(_token:string):Promise<never>{throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');}
 async discoverAccounts(_token:string):Promise<never>{throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');}
 async verifyAccount(_token:string,_accountId:string):Promise<never>{throw new MetaAuthorizationError('AUTHORIZATION_NOT_ENABLED');}
}
