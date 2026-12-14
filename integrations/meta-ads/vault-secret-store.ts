import type {SqlExecutor} from '../../database/database.js';
import type {MetaSecretStore,MetaCredentialScope} from './credentials.js';
import {MetaCredentialVault} from './credential-vault.js';
import {MetaAuthorizationError} from './authorization-contract.js';
/** Selected Workspace connection reference bridge for BOTH employee READ views. */
export class VaultMetaSecretStore implements MetaSecretStore {
 constructor(private readonly database:SqlExecutor,private readonly vault:MetaCredentialVault){}
 async withToken<T>(scope:MetaCredentialScope,use:(token:string)=>Promise<T>):Promise<T>{const r=await this.database.query<{attempt_id:string}>(`SELECT v.attempt_id FROM meta_credential_references r JOIN meta_oauth_secret_vault v ON v.workspace_id=r.workspace_id AND v.reference_id=r.reference_id JOIN workspace_meta_connections c ON c.workspace_id=r.workspace_id AND c.connection_id=r.connection_id WHERE r.workspace_id=$1 AND r.connection_id=$2 AND r.reference_id=$3 AND c.status='CONNECTED' AND c.read_capability=true`,[scope.workspaceId,scope.connectionId,scope.referenceId]);if(!r.rows[0])throw new MetaAuthorizationError('AUTH_EXPIRED');return this.vault.withToken(scope.workspaceId,r.rows[0].attempt_id,scope.referenceId,use);}
 toJSON(){return {boundary:'WORKSPACE_VAULT_REFERENCE'};}
}
