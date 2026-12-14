-- Student-owned OpenAI credential metadata and encrypted server-side vault.
-- Plaintext credentials are never stored in PostgreSQL or returned to clients.
CREATE TABLE openai_provider_connections (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  provider text NOT NULL DEFAULT 'openai' CHECK(provider = 'openai'),
  status text NOT NULL CHECK(status IN (
    'NOT_CONNECTED','CONNECTED','INVALID_API_KEY','INSUFFICIENT_QUOTA',
    'BILLING_REQUIRED','RATE_LIMITED','NETWORK_ERROR','PROVIDER_ERROR','UNKNOWN'
  )),
  credential_source text NOT NULL CHECK(credential_source IN ('LOCAL_ENCRYPTED_VAULT','SERVER_ENVIRONMENT')),
  credential_id uuid NOT NULL,
  ciphertext text,
  nonce text,
  auth_tag text,
  key_fingerprint_sha256 text NOT NULL CHECK(key_fingerprint_sha256 ~ '^[a-f0-9]{64}$'),
  masked_hint text NOT NULL,
  model_policy text NOT NULL DEFAULT 'SYSTEM_ROUTING',
  last_tested_at timestamptz,
  provider_response_id text,
  provider_error_code text,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (credential_source = 'LOCAL_ENCRYPTED_VAULT' AND ciphertext IS NOT NULL AND nonce IS NOT NULL AND auth_tag IS NOT NULL)
    OR
    (credential_source = 'SERVER_ENVIRONMENT' AND ciphertext IS NULL AND nonce IS NULL AND auth_tag IS NULL)
  )
);

