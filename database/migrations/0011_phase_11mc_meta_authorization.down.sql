DROP TABLE meta_connection_authorization;
ALTER TABLE meta_authorization_attempts DROP CONSTRAINT meta_auth_vault_scope;
DROP TABLE meta_oauth_secret_vault;
DROP TABLE meta_authorization_attempts;
