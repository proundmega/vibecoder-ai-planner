-- Migration: 109_provider_credential_versions.sql
-- fg-183 (fg-54 D12): bounded encrypted secret-version history for the
-- provider registry credentials used by agent runtimes and the fleet.
--
-- Only ciphertext is stored in api_key_encrypted and only the masked hint in
-- api_key_masked. There is never a plaintext secret column. Existing
-- credentials are backfilled as one active version so rollback has a baseline.

CREATE TABLE IF NOT EXISTS provider_credential_versions (
  id BIGSERIAL PRIMARY KEY,
  credential_id BIGINT NOT NULL REFERENCES provider_credentials(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  api_key_encrypted TEXT NOT NULL,
  api_key_masked VARCHAR(32) NOT NULL DEFAULT '****',
  provider_type VARCHAR(50),
  base_url TEXT,
  label VARCHAR(120),
  model_info JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT provider_credential_versions_credential_version_key
    UNIQUE (credential_id, version_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_provider_credential_versions_active
  ON provider_credential_versions(credential_id)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_provider_credential_versions_credential
  ON provider_credential_versions(credential_id, version_number DESC);

INSERT INTO provider_credential_versions
  (credential_id, version_number, api_key_encrypted, api_key_masked,
   provider_type, base_url, label, created_by, is_active, created_at, metadata)
SELECT pc.id,
       GREATEST(pc.version, 1),
       pc.api_key_encrypted,
       '****',
       pc.provider_type,
       pc.base_url,
       'Initial version',
       pc.created_by,
       TRUE,
       COALESCE(pc.updated_at, pc.created_at, NOW()),
       '{"backfilled":true,"action":"backfilled"}'::jsonb
FROM provider_credentials pc
WHERE NOT EXISTS (
  SELECT 1 FROM provider_credential_versions v WHERE v.credential_id = pc.id
)
ON CONFLICT (credential_id, version_number) DO NOTHING;
