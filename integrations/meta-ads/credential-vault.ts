import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import type {SqlExecutor} from '../../database/database.js';
import {MetaAuthorizationError} from './authorization-contract.js';
/** Separate AES-256-GCM vault. Master key stays in secure server configuration.
 * AAD binds ciphertext to workspace, attempt and reference. No plaintext SQL/logs. */
export class MetaCredentialVault {
 #key:Buffer;
 constructor(private readonly database:SqlExecutor,key:string,private readonly now:()=>Date=()=>new Date()){this.#key=Buffer.from(key,'base64');if(this.#key.length!==32)throw new MetaAuthorizationError('CONFIGURATION_REQUIRED');}
 async put(workspaceId:string,attemptId:string,token:string,expiresAt:string|null){
  if(!token||token.length>20_000)throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');
  const referenceId=randomUUID(),nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.#key,nonce);
  cipher.setAAD(Buffer.from(`${workspaceId}:${attemptId}:${referenceId}`));const ciphertext=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
  await this.database.query('INSERT INTO meta_oauth_secret_vault(reference_id,workspace_id,attempt_id,ciphertext,nonce,auth_tag,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[referenceId,workspaceId,attemptId,ciphertext.toString('base64'),nonce.toString('base64'),cipher.getAuthTag().toString('base64'),expiresAt]);return referenceId;
 }
 async withToken<T>(workspaceId:string,attemptId:string,referenceId:string,use:(token:string)=>Promise<T>):Promise<T>{
  const r=await this.database.query<{ciphertext:string;nonce:string;auth_tag:string;expires_at:Date|string|null;revoked_at:unknown}>('SELECT ciphertext,nonce,auth_tag,expires_at,revoked_at FROM meta_oauth_secret_vault WHERE workspace_id=$1 AND attempt_id=$2 AND reference_id=$3',[workspaceId,attemptId,referenceId]);const row=r.rows[0];
  if(!row||row.revoked_at||(row.expires_at&&new Date(row.expires_at).getTime()<=this.now().getTime()))throw new MetaAuthorizationError('AUTH_EXPIRED');
  try{const cipher=createDecipheriv('aes-256-gcm',this.#key,Buffer.from(row.nonce,'base64'));cipher.setAAD(Buffer.from(`${workspaceId}:${attemptId}:${referenceId}`));cipher.setAuthTag(Buffer.from(row.auth_tag,'base64'));const token=Buffer.concat([cipher.update(Buffer.from(row.ciphertext,'base64')),cipher.final()]).toString('utf8');return await use(token);}catch(e){if(e instanceof MetaAuthorizationError)throw e;throw new MetaAuthorizationError('AUTH_PROVIDER_ERROR');}
 }
 async revoke(workspaceId:string,referenceId:string,executor:SqlExecutor=this.database){await executor.query('UPDATE meta_oauth_secret_vault SET revoked_at=$3 WHERE workspace_id=$1 AND reference_id=$2',[workspaceId,referenceId,this.now().toISOString()]);}
 toJSON(){return {boundary:'ENCRYPTED_META_VAULT'};}
}
